import { Test } from '@nestjs/testing';
import { AppModule } from './app.module';
import { VideoProcessor } from './videos/video.processor';
import { WorkerModule } from './worker.module';

describe('WorkerModule', () => {
  it('resolves VideoProcessor and the API module does not provide it', async () => {
    const worker = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    expect(worker.get(VideoProcessor)).toBeInstanceOf(VideoProcessor);
    await worker.close();

    const api = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    expect(() => api.get(VideoProcessor)).toThrow();
    await api.close();
  }, 30000);
});
