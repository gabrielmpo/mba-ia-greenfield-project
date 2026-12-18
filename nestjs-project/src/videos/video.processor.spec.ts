import { Test } from '@nestjs/testing';
import { Job, UnrecoverableError } from 'bullmq';
import { StorageService } from '../storage/storage.service';
import { Video } from './entities/video.entity';
import { VIDEO_MEDIA_RUNNER, VideoMediaRunner } from './video-media.runner';
import { VideoProcessingJob } from '../queue/video-processing.job';
import { VideoProcessor } from './video.processor';
import { VideosService } from './videos.service';

describe('VideoProcessor', () => {
  const videos = {
    findById: jest.fn(),
    markReady: jest.fn(),
    markError: jest.fn(),
  };
  const storage = {
    downloadToFile: jest.fn(),
    putFile: jest.fn(),
  };
  const media: VideoMediaRunner = {
    probe: jest.fn(),
    thumbnail: jest.fn(),
  };

  let processor: VideoProcessor;

  beforeEach(async () => {
    jest.clearAllMocks();
    const module = await Test.createTestingModule({
      providers: [
        VideoProcessor,
        { provide: VideosService, useValue: videos },
        { provide: StorageService, useValue: storage },
        { provide: VIDEO_MEDIA_RUNNER, useValue: media },
      ],
    }).compile();
    processor = module.get(VideoProcessor);
  });

  function job(attemptsMade = 1): Job<VideoProcessingJob> {
    return {
      data: { videoId: 'video-1' },
      opts: { attempts: 3 },
      attemptsMade,
    } as Job<VideoProcessingJob>;
  }

  it('marks the video ready when the runner returns a stream', async () => {
    videos.findById.mockResolvedValue({
      id: 'video-1',
      status: 'processing',
      original_key: 'videos/video-1/original',
    } as Video);
    (media.probe as jest.Mock).mockResolvedValue({
      durationSeconds: 1.5,
      metadata: { width: 128, height: 72, codec: 'h264' },
    });
    (media.thumbnail as jest.Mock).mockResolvedValue(undefined);
    storage.downloadToFile.mockResolvedValue(undefined);
    storage.putFile.mockResolvedValue(undefined);

    await processor.process(job());

    expect(videos.markReady).toHaveBeenCalledWith('video-1', {
      durationSeconds: 1.5,
      metadata: { width: 128, height: 72, codec: 'h264' },
      thumbnailKey: 'videos/video-1/thumbnail.jpg',
    });
    expect(videos.markError).not.toHaveBeenCalled();
  });

  it('throws UnrecoverableError when the file has no video stream', async () => {
    videos.findById.mockResolvedValue({
      id: 'video-1',
      status: 'processing',
      original_key: 'videos/video-1/original',
    });
    storage.downloadToFile.mockResolvedValue(undefined);
    (media.probe as jest.Mock).mockRejectedValue(
      new Error('File has no readable video stream'),
    );

    await expect(processor.process(job())).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
    expect(videos.markReady).not.toHaveBeenCalled();
    expect(videos.markError).not.toHaveBeenCalled();
  });

  it('does not mark error inside process when the runner throws a transient error', async () => {
    videos.findById.mockResolvedValue({
      id: 'video-1',
      status: 'processing',
      original_key: 'videos/video-1/original',
    });
    storage.downloadToFile.mockRejectedValue(new Error('timeout'));

    await expect(processor.process(job())).rejects.toThrow('timeout');
    expect(videos.markError).not.toHaveBeenCalled();
  });

  it('marks error only when attempts are exhausted or the error is permanent', async () => {
    await processor.onFailed(job(1), new Error('timeout'));
    expect(videos.markError).not.toHaveBeenCalled();

    await processor.onFailed(job(3), new Error('timeout'));
    expect(videos.markError).toHaveBeenCalledWith('video-1', 'timeout');

    videos.markError.mockClear();
    await processor.onFailed(job(1), new UnrecoverableError('bad file'));
    expect(videos.markError).toHaveBeenCalledWith('video-1', 'bad file');
  });
});
