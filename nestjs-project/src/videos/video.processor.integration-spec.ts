import { execFile } from 'child_process';
import { randomUUID } from 'crypto';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import appConfig from '../config/app.config';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video } from './entities/video.entity';
import {
  SystemVideoMediaRunner,
  VIDEO_MEDIA_RUNNER,
} from './video-media.runner';
import { VideoProcessor } from './video.processor';
import { VideosModule } from './videos.module';
import { Job, UnrecoverableError } from 'bullmq';
import { VideoProcessingJob } from '../queue/video-processing.job';

const execFileAsync = promisify(execFile);
const ffmpegRequired = process.env.REQUIRE_FFMPEG === '1';

async function ffmpegAvailable(): Promise<boolean> {
  try {
    await execFileAsync('ffprobe', ['-version']);
    await execFileAsync('ffmpeg', ['-version']);
    return true;
  } catch {
    return false;
  }
}

const suite = ffmpegRequired ? describe : describe.skip;

suite('VideoProcessor (integration)', () => {
  let processor: VideoProcessor;
  let storage: StorageService;
  let dataSource: DataSource;
  let users: Repository<User>;
  let channels: Repository<Channel>;
  let videos: Repository<Video>;

  beforeAll(async () => {
    const available = await ffmpegAvailable();
    if (!available) {
      throw new Error(
        'ffprobe and ffmpeg must be installed when REQUIRE_FFMPEG=1',
      );
    }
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
        StorageModule,
        VideosModule,
      ],
      providers: [
        SystemVideoMediaRunner,
        { provide: VIDEO_MEDIA_RUNNER, useExisting: SystemVideoMediaRunner },
        VideoProcessor,
      ],
    }).compile();
    await module.init();
    processor = module.get(VideoProcessor);
    storage = module.get(StorageService);
    dataSource = module.get(DataSource);
    users = dataSource.getRepository(User);
    channels = dataSource.getRepository(Channel);
    videos = dataSource.getRepository(Video);
  }, 30000);

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      await dataSource.destroy();
    }
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  async function ownerChannel(): Promise<Channel> {
    const user = await users.save(
      users.create({
        email: `ff-${randomUUID()}@example.com`,
        password: 'hashed',
        is_confirmed: true,
      }),
    );
    return channels.save(
      channels.create({
        name: 'FF',
        nickname: `ff${randomUUID().slice(0, 8)}`,
        user_id: user.id,
      }),
    );
  }

  it('stores duration, metadata, and a jpeg thumbnail for a real sample', async () => {
    const channel = await ownerChannel();
    const video = await videos.save(
      videos.create({
        public_id: randomUUID().replace(/-/g, '').slice(0, 21),
        title: 'Sample',
        channel_id: channel.id,
        status: 'processing',
        original_key: `videos/${randomUUID()}/original`,
        file_name: 'sample.mp4',
        content_type: 'video/mp4',
        byte_size: '1',
      }),
    );
    video.original_key = `videos/${video.id}/original`;
    await videos.save(video);

    const dir = await mkdtemp(join(tmpdir(), 'sample-'));
    const sample = join(dir, 'sample.mp4');
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=1:size=128x72:rate=10',
      '-pix_fmt',
      'yuv420p',
      sample,
    ]);
    await storage.putFile(video.original_key, sample, 'video/mp4');
    await rm(dir, { recursive: true, force: true });

    await processor.process({
      data: { videoId: video.id },
      opts: { attempts: 3 },
      attemptsMade: 1,
    } as Job<VideoProcessingJob>);

    const ready = await videos.findOneByOrFail({ id: video.id });
    expect(ready.status).toBe('ready');
    expect(Number(ready.duration_seconds)).toBeGreaterThan(0);
    expect(ready.metadata).toEqual(
      expect.objectContaining({
        width: 128,
        height: 72,
        codec: expect.any(String),
      }),
    );
    await expect(
      storage.objectExists(`videos/${video.id}/thumbnail.jpg`),
    ).resolves.toBe(true);
  });

  it('marks a non-video object as error and keeps the original', async () => {
    const channel = await ownerChannel();
    const video = await videos.save(
      videos.create({
        public_id: randomUUID().replace(/-/g, '').slice(0, 21),
        title: 'Text',
        channel_id: channel.id,
        status: 'processing',
        original_key: 'pending',
        file_name: 'note.txt',
        content_type: 'video/mp4',
        byte_size: '4',
      }),
    );
    video.original_key = `videos/${video.id}/original`;
    await videos.save(video);
    const dir = await mkdtemp(join(tmpdir(), 'bad-'));
    const file = join(dir, 'note.txt');
    await execFileAsync('bash', ['-lc', `printf 'not a video' > '${file}'`]);
    await storage.putFile(video.original_key, file, 'text/plain');
    await rm(dir, { recursive: true, force: true });

    await expect(
      processor.process({
        data: { videoId: video.id },
        opts: { attempts: 3 },
        attemptsMade: 1,
      } as Job<VideoProcessingJob>),
    ).rejects.toThrow(UnrecoverableError);

    await processor.onFailed(
      {
        data: { videoId: video.id },
        opts: { attempts: 3 },
        attemptsMade: 1,
      } as Job<VideoProcessingJob>,
      new UnrecoverableError('bad'),
    );

    const failed = await videos.findOneByOrFail({ id: video.id });
    expect(failed.status).toBe('error');
    await expect(storage.objectExists(video.original_key)).resolves.toBe(true);
  });
});
