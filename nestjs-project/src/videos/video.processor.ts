import { Inject } from '@nestjs/common';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Job, UnrecoverableError } from 'bullmq';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { VideoProcessingJob } from '../queue/video-processing.job';
import { StorageService } from '../storage/storage.service';
import {
  VIDEO_MEDIA_RUNNER,
  type VideoMediaRunner,
} from './video-media.runner';
import { VIDEO_PROCESSING_QUEUE } from './video.constants';
import { VideosService } from './videos.service';

@Processor(VIDEO_PROCESSING_QUEUE)
export class VideoProcessor extends WorkerHost {
  constructor(
    private readonly videos: VideosService,
    private readonly storage: StorageService,
    @Inject(VIDEO_MEDIA_RUNNER)
    private readonly media: VideoMediaRunner,
  ) {
    super();
  }

  async process(job: Job<VideoProcessingJob>): Promise<void> {
    const video = await this.videos.findById(job.data.videoId);
    if (!video) {
      throw new UnrecoverableError('Video not found');
    }
    if (video.status === 'ready') {
      return;
    }
    if (video.status === 'error') {
      throw new UnrecoverableError('Video already failed');
    }
    if (video.status !== 'processing') {
      throw new UnrecoverableError('Video is not processing');
    }

    const dir = await mkdtemp(join(tmpdir(), 'streamtube-'));
    const source = join(dir, 'original');
    const thumb = join(dir, 'thumbnail.jpg');
    try {
      await this.storage.downloadToFile(video.original_key, source);
      let probed: Awaited<ReturnType<VideoMediaRunner['probe']>>;
      try {
        probed = await this.media.probe(source);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unreadable video';
        throw new UnrecoverableError(message);
      }
      await this.media.thumbnail(source, thumb);
      const thumbnailKey = `videos/${video.id}/thumbnail.jpg`;
      await this.storage.putFile(thumbnailKey, thumb, 'image/jpeg');
      await this.videos.markReady(video.id, {
        durationSeconds: probed.durationSeconds,
        metadata: probed.metadata,
        thumbnailKey,
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  @OnWorkerEvent('failed')
  async onFailed(
    job: Job<VideoProcessingJob> | undefined,
    error: Error,
  ): Promise<void> {
    if (!job) {
      return;
    }
    const attempts = job.opts.attempts ?? 1;
    const permanent =
      error instanceof UnrecoverableError ||
      error.name === 'UnrecoverableError';
    if (permanent || job.attemptsMade >= attempts) {
      await this.videos.markError(job.data.videoId, error.message);
    }
  }
}
