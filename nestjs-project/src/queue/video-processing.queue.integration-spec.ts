import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { Queue } from 'bullmq';
import queueConfig from '../config/queue.config';
import {
  VIDEO_PROCESS_JOB,
  VIDEO_PROCESSING_QUEUE,
} from '../videos/video.constants';
import { QueueModule } from './queue.module';

describe('video-processing queue (integration)', () => {
  let queue: Queue;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [queueConfig] }),
        QueueModule,
      ],
    }).compile();
    queue = module.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
  }, 30000);

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await queue.close();
  });

  it('stores one job and ignores a second add with the same job id', async () => {
    const videoId = '11111111-1111-4111-8111-111111111111';
    await queue.add(VIDEO_PROCESS_JOB, { videoId }, { jobId: videoId });
    try {
      await queue.add(VIDEO_PROCESS_JOB, { videoId }, { jobId: videoId });
    } catch (err) {
      expect(err).toBeInstanceOf(Error);
    }
    const jobs = await queue.getJobs(['waiting', 'delayed']);
    const matches = jobs.filter((job) => job.id === videoId);
    expect(matches).toHaveLength(1);
    expect(matches[0].data).toEqual({ videoId });
  });
});
