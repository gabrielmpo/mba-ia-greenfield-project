import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import appConfig from '../config/app.config';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video } from './entities/video.entity';
import { VIDEO_PROCESSING_QUEUE } from './video.constants';
import { VideosModule } from './videos.module';
import { VideosService } from './videos.service';

describe('VideosService (integration)', () => {
  let service: VideosService;
  let storage: StorageService;
  let dataSource: DataSource;
  let users: Repository<User>;
  let channels: Repository<Channel>;
  let videos: Repository<Video>;
  let queue: Queue;

  beforeAll(async () => {
    const options = createTestDataSource([
      User,
      Channel,
      Video,
      RefreshToken,
      VerificationToken,
    ]).options;
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [appConfig, storageConfig, queueConfig],
        }),
        TypeOrmModule.forRoot(options),
        VideosModule,
      ],
    }).compile();
    await module.init();
    service = module.get(VideosService);
    storage = module.get(StorageService);
    dataSource = module.get(DataSource);
    users = dataSource.getRepository(User);
    channels = dataSource.getRepository(Channel);
    videos = dataSource.getRepository(Video);
    queue = module.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
  }, 30000);

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await queue.close();
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await queue.obliterate({ force: true });
    await cleanAllTables(dataSource);
  });

  async function createOwner(): Promise<{ user: User; channel: Channel }> {
    const user = await users.save(
      users.create({
        email: `owner-${Date.now()}-${Math.random()}@example.com`,
        password: 'hashed',
        is_confirmed: true,
      }),
    );
    const channel = await channels.save(
      channels.create({
        name: 'Owner',
        nickname: `own${Date.now()}`.slice(0, 50),
        user_id: user.id,
      }),
    );
    return { user, channel };
  }

  it('creates a draft and a multipart upload whose part count matches the size', async () => {
    const { user } = await createOwner();
    const started = await service.startUpload(user.id, {
      fileName: 'holiday.mp4',
      contentType: 'video/mp4',
      byteSize: 20,
    });
    expect(started.title).toBe('holiday');
    expect(started.parts).toHaveLength(1);
    const row = await videos.findOneByOrFail({ id: started.id });
    expect(row.status).toBe('draft');
    expect(row.upload_id).toBe(started.uploadId);
  });

  it('completes a one-part upload and enqueues a single job', async () => {
    const { user } = await createOwner();
    const started = await service.startUpload(user.id, {
      fileName: 'clip.mp4',
      contentType: 'video/mp4',
      byteSize: 4,
      title: 'Clip',
    });
    const put = await fetch(started.parts[0].url, {
      method: 'PUT',
      body: Buffer.from('data'),
    });
    const etag = put.headers.get('etag') as string;
    const completed = await service.completeUpload(user.id, started.publicId, {
      uploadId: started.uploadId,
      parts: [{ partNumber: 1, etag }],
    });
    expect(completed.status).toBe('processing');
    expect(completed.title).toBe('Clip');
    const again = await service.completeUpload(user.id, started.publicId, {
      uploadId: started.uploadId,
      parts: [{ partNumber: 1, etag }],
    });
    expect(again.status).toBe('processing');
    const jobs = await queue.getJobs(['waiting', 'delayed', 'active']);
    expect(jobs.filter((job) => job.id === started.id)).toHaveLength(1);
  });

  it('aborts a draft and refuses to delete a ready video', async () => {
    const { user } = await createOwner();
    const started = await service.startUpload(user.id, {
      fileName: 'clip.mp4',
      contentType: 'video/mp4',
      byteSize: 4,
    });
    await service.deleteDraft(user.id, started.publicId);
    await expect(videos.findOneBy({ id: started.id })).resolves.toBeNull();

    const kept = await service.startUpload(user.id, {
      fileName: 'keep.mp4',
      contentType: 'video/mp4',
      byteSize: 4,
    });
    await videos.update({ id: kept.id }, { status: 'ready' });
    await expect(service.deleteDraft(user.id, kept.publicId)).rejects.toThrow(
      'Video upload is no longer a draft',
    );
    await expect(videos.findOneBy({ id: kept.id })).resolves.toBeTruthy();
  });

  it('serves a ranged playback URL and an attachment download URL', async () => {
    const { user } = await createOwner();
    const started = await service.startUpload(user.id, {
      fileName: 'play.mp4',
      contentType: 'video/mp4',
      byteSize: 3,
    });
    const put = await fetch(started.parts[0].url, {
      method: 'PUT',
      body: Buffer.from('xyz'),
    });
    await storage.completeMultipartUpload({
      key: `videos/${started.id}/original`,
      uploadId: started.uploadId,
      parts: [{ partNumber: 1, etag: put.headers.get('etag') as string }],
    });
    await videos.update({ id: started.id }, { status: 'ready' });

    const playback = await service.createPlaybackUrl(user.id, started.publicId);
    expect(playback.expiresIn).toBe(3600);
    const ranged = await fetch(playback.url, {
      headers: { Range: 'bytes=0-0' },
    });
    expect(ranged.status).toBe(206);

    const download = await service.createDownloadUrl(user.id, started.publicId);
    expect(download.expiresIn).toBe(900);
    const full = await fetch(download.url);
    expect(full.status).toBe(200);
    expect(full.headers.get('content-disposition')).toContain('attachment');
  });
});
