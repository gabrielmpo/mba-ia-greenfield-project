import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { nanoid } from 'nanoid';
import { QueryFailedError, Repository } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import storageConfig from '../config/storage.config';
import { StorageService } from '../storage/storage.service';
import { CompleteVideoUploadDto } from './dto/complete-video-upload.dto';
import { CreateVideoUploadDto } from './dto/create-video-upload.dto';
import { Video } from './entities/video.entity';
import {
  ChannelNotFoundException,
  InvalidUploadPartsException,
  QueueUnavailableException,
  StorageUnavailableException,
  VideoNotDraftException,
  VideoNotFoundException,
  VideoNotReadyException,
} from './exceptions/video.exceptions';
import { titleFromFileName } from './title.util';
import {
  SignedUrlView,
  VIDEO_PROCESS_JOB,
  VIDEO_PROCESSING_QUEUE,
  VideoMetadata,
  VideoUploadView,
  VideoView,
} from './video.constants';

const PG_UNIQUE_VIOLATION = '23505';
const PUBLIC_ID_ATTEMPTS = 5;

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videos: Repository<Video>,
    @InjectRepository(Channel)
    private readonly channels: Repository<Channel>,
    private readonly storage: StorageService,
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly videoQueue: Queue,
    @Inject(storageConfig.KEY)
    private readonly storageCfg: ConfigType<typeof storageConfig>,
  ) {}

  async startUpload(
    userId: string,
    dto: CreateVideoUploadDto,
  ): Promise<VideoUploadView> {
    const channel = await this.channels.findOne({
      where: { user_id: userId },
    });
    if (!channel) {
      throw new ChannelNotFoundException();
    }

    const title = dto.title?.trim() || titleFromFileName(dto.fileName);
    const video = await this.insertDraft(channel.id, dto, title);
    const key = `videos/${video.id}/original`;

    let uploadId: string;
    try {
      uploadId = await this.storage.createMultipartUpload(key, dto.contentType);
    } catch {
      await this.videos.delete(video.id);
      throw new StorageUnavailableException();
    }

    video.original_key = key;
    video.upload_id = uploadId;
    await this.videos.save(video);

    const partCount = Math.ceil(dto.byteSize / this.storageCfg.partSizeBytes);
    const parts: { partNumber: number; url: string }[] = [];
    try {
      for (let partNumber = 1; partNumber <= partCount; partNumber++) {
        const url = await this.storage.presignUploadPart({
          key,
          uploadId,
          partNumber,
          expiresIn: this.storageCfg.uploadPartTtlSeconds,
        });
        parts.push({ partNumber, url });
      }
    } catch {
      await this.storage
        .abortMultipartUpload(key, uploadId)
        .catch(() => undefined);
      await this.videos.delete(video.id);
      throw new StorageUnavailableException();
    }

    return {
      id: video.id,
      publicId: video.public_id,
      title: video.title,
      status: 'draft',
      uploadId,
      partSize: this.storageCfg.partSizeBytes,
      parts,
    };
  }

  async completeUpload(
    userId: string,
    publicId: string,
    dto: CompleteVideoUploadDto,
  ): Promise<VideoView> {
    const video = await this.findOwned(userId, publicId);
    if (video.status === 'processing' && video.upload_id === dto.uploadId) {
      return this.toView(video, null);
    }
    if (video.status !== 'draft') {
      throw new VideoNotDraftException();
    }
    if (video.upload_id !== dto.uploadId) {
      throw new InvalidUploadPartsException();
    }

    const partCount = Math.ceil(
      Number(video.byte_size) / this.storageCfg.partSizeBytes,
    );
    const numbers = dto.parts
      .map((part) => part.partNumber)
      .sort((a, b) => a - b);
    const expected = Array.from({ length: partCount }, (_, i) => i + 1);
    const matches =
      numbers.length === expected.length &&
      numbers.every((value, index) => value === expected[index]);
    if (!matches) {
      throw new InvalidUploadPartsException();
    }

    try {
      await this.storage.completeMultipartUpload({
        key: video.original_key,
        uploadId: dto.uploadId,
        parts: dto.parts,
      });
    } catch {
      const exists = await this.storage
        .objectExists(video.original_key)
        .catch(() => false);
      if (!exists) {
        throw new StorageUnavailableException();
      }
    }

    try {
      await this.videoQueue.add(
        VIDEO_PROCESS_JOB,
        { videoId: video.id },
        {
          jobId: video.id,
          attempts: 3,
          backoff: { type: 'exponential', delay: 1000 },
        },
      );
    } catch (err) {
      if (!jobAlreadyExists(err)) {
        throw new QueueUnavailableException();
      }
    }

    video.status = 'processing';
    const saved = await this.videos.save(video);
    return this.toView(saved, null);
  }

  async deleteDraft(userId: string, publicId: string): Promise<void> {
    const video = await this.findOwned(userId, publicId);
    if (video.status !== 'draft') {
      throw new VideoNotDraftException();
    }
    if (video.upload_id) {
      try {
        await this.storage.abortMultipartUpload(
          video.original_key,
          video.upload_id,
        );
      } catch {
        throw new StorageUnavailableException();
      }
    }
    await this.videos.delete(video.id);
  }

  async getForOwner(userId: string, publicId: string): Promise<VideoView> {
    const video = await this.findOwned(userId, publicId);
    const thumbnailUrl =
      video.status === 'ready' && video.thumbnail_key
        ? await this.storage.presignGetObject({
            key: video.thumbnail_key,
            expiresIn: this.storageCfg.playbackTtlSeconds,
          })
        : null;
    return this.toView(video, thumbnailUrl);
  }

  async createPlaybackUrl(
    userId: string,
    publicId: string,
  ): Promise<SignedUrlView> {
    const video = await this.requireReady(userId, publicId);
    const url = await this.storage.presignGetObject({
      key: video.original_key,
      expiresIn: this.storageCfg.playbackTtlSeconds,
    });
    return { url, expiresIn: this.storageCfg.playbackTtlSeconds };
  }

  async createDownloadUrl(
    userId: string,
    publicId: string,
  ): Promise<SignedUrlView> {
    const video = await this.requireReady(userId, publicId);
    const safeName = video.file_name.replace(/["\r\n]/g, '');
    const url = await this.storage.presignGetObject({
      key: video.original_key,
      expiresIn: this.storageCfg.downloadTtlSeconds,
      responseContentDisposition: `attachment; filename="${safeName}"`,
    });
    return { url, expiresIn: this.storageCfg.downloadTtlSeconds };
  }

  async findById(id: string): Promise<Video | null> {
    return this.videos.findOne({ where: { id } });
  }

  async markReady(
    id: string,
    input: {
      durationSeconds: number;
      metadata: VideoMetadata;
      thumbnailKey: string;
    },
  ): Promise<void> {
    await this.videos.update(
      { id, status: 'processing' },
      {
        status: 'ready',
        duration_seconds: input.durationSeconds,
        metadata: input.metadata,
        thumbnail_key: input.thumbnailKey,
        failure_reason: null,
      },
    );
  }

  async markError(id: string, reason: string): Promise<void> {
    await this.videos.update(
      { id, status: 'processing' },
      {
        status: 'error',
        failure_reason: reason.slice(0, 500),
      },
    );
  }

  private async requireReady(userId: string, publicId: string): Promise<Video> {
    const video = await this.findOwned(userId, publicId);
    if (video.status !== 'ready') {
      throw new VideoNotReadyException();
    }
    return video;
  }

  private async findOwned(userId: string, publicId: string): Promise<Video> {
    const channel = await this.channels.findOne({
      where: { user_id: userId },
    });
    if (!channel) {
      throw new VideoNotFoundException();
    }
    const video = await this.videos.findOne({
      where: { public_id: publicId, channel_id: channel.id },
    });
    if (!video) {
      throw new VideoNotFoundException();
    }
    return video;
  }

  private async insertDraft(
    channelId: string,
    dto: CreateVideoUploadDto,
    title: string,
  ): Promise<Video> {
    let lastError: unknown;
    for (let attempt = 0; attempt < PUBLIC_ID_ATTEMPTS; attempt++) {
      try {
        return await this.videos.save(
          this.videos.create({
            public_id: nanoid(),
            title,
            channel_id: channelId,
            status: 'draft',
            original_key: 'pending',
            thumbnail_key: null,
            upload_id: null,
            file_name: dto.fileName,
            content_type: dto.contentType,
            byte_size: String(dto.byteSize),
            duration_seconds: null,
            metadata: null,
            failure_reason: null,
          }),
        );
      } catch (err) {
        lastError = err;
        if (!isUniquePublicId(err)) {
          throw err;
        }
      }
    }
    throw lastError;
  }

  private toView(video: Video, thumbnailUrl: string | null): VideoView {
    return {
      id: video.id,
      publicId: video.public_id,
      title: video.title,
      status: video.status,
      fileName: video.file_name,
      contentType: video.content_type,
      byteSize: Number(video.byte_size),
      durationSeconds:
        video.duration_seconds === null || video.duration_seconds === undefined
          ? null
          : Number(video.duration_seconds),
      metadata: video.metadata,
      failureReason: video.failure_reason,
      thumbnailUrl,
      createdAt: video.created_at.toISOString(),
      updatedAt: video.updated_at.toISOString(),
    };
  }
}

function isUniquePublicId(err: unknown): boolean {
  if (!(err instanceof QueryFailedError)) {
    return false;
  }
  const driver = err as QueryFailedError & { code?: string; detail?: string };
  return (
    driver.code === PG_UNIQUE_VIOLATION &&
    typeof driver.detail === 'string' &&
    driver.detail.includes('public_id')
  );
}

function jobAlreadyExists(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  return (
    err.name === 'JobIdAlreadyExists' ||
    err.message.toLowerCase().includes('already exists')
  );
}
