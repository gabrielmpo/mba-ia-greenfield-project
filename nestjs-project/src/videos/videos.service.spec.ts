import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueryFailedError } from 'typeorm';
import storageConfig from '../config/storage.config';
import { Channel } from '../channels/entities/channel.entity';
import { StorageService } from '../storage/storage.service';
import { Video } from './entities/video.entity';
import {
  ChannelNotFoundException,
  VideoNotDraftException,
  VideoNotFoundException,
  VideoNotReadyException,
} from './exceptions/video.exceptions';
import { VIDEO_PROCESSING_QUEUE } from './video.constants';
import { VideosService } from './videos.service';

describe('VideosService', () => {
  const channels = { findOne: jest.fn() };
  const videos = {
    create: jest.fn((value) => value),
    save: jest.fn(),
    findOne: jest.fn(),
    delete: jest.fn(),
    update: jest.fn(),
  };
  const storage = {
    createMultipartUpload: jest.fn(),
    presignUploadPart: jest.fn(),
    completeMultipartUpload: jest.fn(),
    abortMultipartUpload: jest.fn(),
    presignGetObject: jest.fn(),
  };
  const queue = { add: jest.fn() };

  let service: VideosService;

  beforeEach(async () => {
    jest.clearAllMocks();
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
      ],
      providers: [
        VideosService,
        { provide: getRepositoryToken(Video), useValue: videos },
        { provide: getRepositoryToken(Channel), useValue: channels },
        { provide: StorageService, useValue: storage },
        { provide: getQueueToken(VIDEO_PROCESSING_QUEUE), useValue: queue },
      ],
    }).compile();
    service = module.get(VideosService);
  });

  it('throws when the user has no channel', async () => {
    channels.findOne.mockResolvedValue(null);
    await expect(
      service.startUpload('user-1', {
        fileName: 'clip.mp4',
        contentType: 'video/mp4',
        byteSize: 10,
      }),
    ).rejects.toBeInstanceOf(ChannelNotFoundException);
  });

  it('retries public id allocation after a unique violation', async () => {
    channels.findOne.mockResolvedValue({ id: 'channel-1' });
    const duplicate = new QueryFailedError('insert', [], new Error('dup'));
    Object.assign(duplicate, {
      code: '23505',
      detail: 'Key (public_id)=(abc) already exists.',
    });
    videos.save
      .mockRejectedValueOnce(duplicate)
      .mockImplementation(async (video: Video) => ({
        ...video,
        id: 'video-1',
        created_at: new Date('2026-01-01T00:00:00.000Z'),
        updated_at: new Date('2026-01-01T00:00:00.000Z'),
      }));
    storage.createMultipartUpload.mockResolvedValue('upload-1');
    storage.presignUploadPart.mockResolvedValue('http://minio:9000/part');

    const result = await service.startUpload('user-1', {
      fileName: 'clip.mp4',
      contentType: 'video/mp4',
      byteSize: 10,
    });

    expect(videos.save).toHaveBeenCalledTimes(3);
    expect(result.title).toBe('clip');
    expect(result.status).toBe('draft');
  });

  it('stores an explicit title', async () => {
    channels.findOne.mockResolvedValue({ id: 'channel-1' });
    videos.save.mockImplementation(async (video: Video) => ({
      ...video,
      id: 'video-1',
      created_at: new Date('2026-01-01T00:00:00.000Z'),
      updated_at: new Date('2026-01-01T00:00:00.000Z'),
    }));
    storage.createMultipartUpload.mockResolvedValue('upload-1');
    storage.presignUploadPart.mockResolvedValue('http://minio:9000/part');

    const result = await service.startUpload('user-1', {
      fileName: 'clip.mp4',
      contentType: 'video/mp4',
      byteSize: 10,
      title: 'My title',
    });

    expect(result.title).toBe('My title');
  });

  it('hides videos owned by someone else', async () => {
    channels.findOne.mockResolvedValue({ id: 'channel-1' });
    videos.findOne.mockResolvedValue(null);
    await expect(
      service.getForOwner('user-1', 'missing'),
    ).rejects.toBeInstanceOf(VideoNotFoundException);
  });

  it('refuses to complete a video that is already ready', async () => {
    channels.findOne.mockResolvedValue({ id: 'channel-1' });
    videos.findOne.mockResolvedValue({
      status: 'ready',
      upload_id: 'up',
      channel_id: 'channel-1',
    });
    await expect(
      service.completeUpload('user-1', 'pub', {
        uploadId: 'up',
        parts: [{ partNumber: 1, etag: '"e"' }],
      }),
    ).rejects.toBeInstanceOf(VideoNotDraftException);
  });

  it('does not change status when the queue rejects the job', async () => {
    channels.findOne.mockResolvedValue({ id: 'channel-1' });
    videos.findOne.mockResolvedValue({
      id: 'video-1',
      status: 'draft',
      upload_id: 'up',
      original_key: 'videos/video-1/original',
      byte_size: '10',
      public_id: 'pub',
      title: 'clip',
      file_name: 'clip.mp4',
      content_type: 'video/mp4',
      duration_seconds: null,
      metadata: null,
      failure_reason: null,
      created_at: new Date(),
      updated_at: new Date(),
    });
    storage.completeMultipartUpload.mockResolvedValue(undefined);
    queue.add.mockRejectedValue(new Error('redis down'));

    await expect(
      service.completeUpload('user-1', 'pub', {
        uploadId: 'up',
        parts: [{ partNumber: 1, etag: '"e"' }],
      }),
    ).rejects.toThrow('Queue is unavailable');
    expect(videos.save).not.toHaveBeenCalled();
  });

  it('refuses playback until the video is ready', async () => {
    channels.findOne.mockResolvedValue({ id: 'channel-1' });
    videos.findOne.mockResolvedValue({ status: 'draft' });
    await expect(
      service.createPlaybackUrl('user-1', 'pub'),
    ).rejects.toBeInstanceOf(VideoNotReadyException);
  });

  it('returns the configured playback ttl when ready', async () => {
    channels.findOne.mockResolvedValue({ id: 'channel-1' });
    videos.findOne.mockResolvedValue({
      status: 'ready',
      original_key: 'videos/1/original',
    });
    storage.presignGetObject.mockResolvedValue('http://minio:9000/play');
    const result = await service.createPlaybackUrl('user-1', 'pub');
    expect(result.expiresIn).toBe(3600);
    expect(result.url).toContain('http://minio:9000');
  });

  it('returns a null thumbnail url while the video is a draft', async () => {
    channels.findOne.mockResolvedValue({ id: 'channel-1' });
    videos.findOne.mockResolvedValue({
      id: 'video-1',
      public_id: 'pub',
      title: 'clip',
      status: 'draft',
      file_name: 'clip.mp4',
      content_type: 'video/mp4',
      byte_size: '10',
      duration_seconds: null,
      metadata: null,
      failure_reason: null,
      thumbnail_key: null,
      created_at: new Date('2026-01-01T00:00:00.000Z'),
      updated_at: new Date('2026-01-01T00:00:00.000Z'),
    });
    const view = await service.getForOwner('user-1', 'pub');
    expect(view.thumbnailUrl).toBeNull();
    expect(storage.presignGetObject).not.toHaveBeenCalled();
  });
});
