import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import storageConfig from '../config/storage.config';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';

describe('StorageService (integration)', () => {
  let storage: StorageService;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    }).compile();
    await module.init();
    storage = module.get(StorageService);
  }, 30000);

  it('uploads one part, completes it, and answers a ranged GET with 206', async () => {
    const key = `tests/${randomUUID()}/original`;
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    const url = await storage.presignUploadPart({
      key,
      uploadId,
      partNumber: 1,
      expiresIn: 300,
    });
    const body = Buffer.from('hello-video');
    const put = await fetch(url, { method: 'PUT', body });
    expect(put.status).toBeGreaterThanOrEqual(200);
    expect(put.status).toBeLessThan(300);
    const etag = put.headers.get('etag');
    expect(etag).toBeTruthy();

    await storage.completeMultipartUpload({
      key,
      uploadId,
      parts: [{ partNumber: 1, etag: etag as string }],
    });

    const getUrl = await storage.presignGetObject({
      key,
      expiresIn: 300,
    });
    const ranged = await fetch(getUrl, { headers: { Range: 'bytes=0-0' } });
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get('content-range')).toContain('bytes');
  });

  it('sets attachment on a full download URL and aborts an incomplete upload', async () => {
    const key = `tests/${randomUUID()}/original`;
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    await storage.abortMultipartUpload(key, uploadId);
    await expect(storage.objectExists(key)).resolves.toBe(false);

    const readyKey = `tests/${randomUUID()}/ready`;
    const readyUpload = await storage.createMultipartUpload(
      readyKey,
      'video/mp4',
    );
    const url = await storage.presignUploadPart({
      key: readyKey,
      uploadId: readyUpload,
      partNumber: 1,
      expiresIn: 300,
    });
    const put = await fetch(url, { method: 'PUT', body: Buffer.from('abc') });
    await storage.completeMultipartUpload({
      key: readyKey,
      uploadId: readyUpload,
      parts: [{ partNumber: 1, etag: put.headers.get('etag') as string }],
    });
    const download = await storage.presignGetObject({
      key: readyKey,
      expiresIn: 300,
      responseContentDisposition: 'attachment; filename="clip.mp4"',
    });
    const response = await fetch(download);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toContain('attachment');
  });
});
