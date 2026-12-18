import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { Video } from '../src/videos/entities/video.entity';

describe('Videos (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let throttlerStorage: ThrottlerStorageService;

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(
      new DomainExceptionFilter(),
      new ValidationExceptionFilter(),
    );
    await app.init();
    dataSource = moduleFixture.get(DataSource);
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
  }, 30000);

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    throttlerStorage.storage.clear();
  });

  async function login(email: string): Promise<{ access_token: string }> {
    const authService = app.get(AuthService);
    const mail = (
      authService as unknown as {
        mailService: {
          sendConfirmationEmail: (
            email: string,
            name: string,
            token: string,
          ) => Promise<void>;
        };
      }
    ).mailService;
    let token = '';
    jest
      .spyOn(mail, 'sendConfirmationEmail')
      .mockImplementationOnce(async (_email, _name, raw: string) => {
        token = raw;
      });
    await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email, password: 'password123' })
      .expect(201);
    await request(app.getHttpServer())
      .get('/auth/confirm-email')
      .query({ token })
      .expect(204);
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password: 'password123' })
      .expect(200);
    return { access_token: res.body.access_token as string };
  }

  it('POST /videos returns 401 without a token', async () => {
    await request(app.getHttpServer())
      .post('/videos')
      .send({ fileName: 'clip.mp4', contentType: 'video/mp4', byteSize: 10 })
      .expect(401);
  });

  it('POST /videos rejects a non-video content type and an oversized file', async () => {
    const { access_token } = await login('videos-invalid@example.com');
    await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${access_token}`)
      .send({ fileName: 'clip.mp4', contentType: 'text/plain', byteSize: 10 })
      .expect(400)
      .expect((res) => {
        expect(res.body.error).toBe('VALIDATION_ERROR');
      });

    await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${access_token}`)
      .send({
        fileName: 'clip.mp4',
        contentType: 'video/mp4',
        byteSize: 10737418241,
      })
      .expect(400);
  });

  it('starts, reads, completes, and blocks other users', async () => {
    const owner = await login('videos-owner@example.com');
    const other = await login('videos-other@example.com');
    const created = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${owner.access_token}`)
      .send({
        fileName: 'holiday.mp4',
        contentType: 'video/mp4',
        byteSize: 8,
      })
      .expect(201);

    expect(created.headers.location).toBe(`/videos/${created.body.publicId}`);
    expect(created.body.title).toBe('holiday');
    expect(created.body.status).toBe('draft');
    expect(created.body.parts).toHaveLength(1);
    expect(created.body.parts[0].url).toMatch(/^http/);

    await request(app.getHttpServer())
      .get(`/videos/${created.body.publicId}`)
      .set('Authorization', `Bearer ${owner.access_token}`)
      .expect(200)
      .expect((res) => {
        expect(res.body.status).toBe('draft');
        expect(res.body.title).toBe('holiday');
        expect(res.body.durationSeconds).toBeNull();
      });

    await request(app.getHttpServer())
      .get(`/videos/${created.body.publicId}`)
      .set('Authorization', `Bearer ${other.access_token}`)
      .expect(404)
      .expect((res) => {
        expect(res.body.error).toBe('VIDEO_NOT_FOUND');
      });

    await request(app.getHttpServer())
      .post(`/videos/${created.body.publicId}/complete`)
      .set('Authorization', `Bearer ${other.access_token}`)
      .send({ uploadId: created.body.uploadId, parts: [] })
      .expect(400);

    const put = await fetch(created.body.parts[0].url, {
      method: 'PUT',
      body: Buffer.from('12345678'),
    });
    const etag = put.headers.get('etag');
    const completed = await request(app.getHttpServer())
      .post(`/videos/${created.body.publicId}/complete`)
      .set('Authorization', `Bearer ${owner.access_token}`)
      .send({
        uploadId: created.body.uploadId,
        parts: [{ partNumber: 1, etag }],
      })
      .expect(200);
    expect(completed.body.status).toBe('processing');
    expect(completed.body.title).toBe('holiday');

    await request(app.getHttpServer())
      .post(`/videos/${created.body.publicId}/complete`)
      .set('Authorization', `Bearer ${owner.access_token}`)
      .send({
        uploadId: created.body.uploadId,
        parts: [{ partNumber: 1, etag }],
      })
      .expect(200);

    await request(app.getHttpServer())
      .get(`/videos/${created.body.publicId}/playback`)
      .set('Authorization', `Bearer ${owner.access_token}`)
      .expect(409)
      .expect((res) => {
        expect(res.body.error).toBe('VIDEO_NOT_READY');
      });

    await dataSource.getRepository(Video).update(
      { id: created.body.id },
      {
        status: 'ready',
        duration_seconds: 1,
        metadata: { width: 1, height: 1, codec: 'h264' },
      },
    );

    await request(app.getHttpServer())
      .get(`/videos/${created.body.publicId}/playback`)
      .set('Authorization', `Bearer ${owner.access_token}`)
      .expect(200)
      .expect((res) => {
        expect(res.body.expiresIn).toBe(3600);
        expect(res.body.url).toMatch(/^http/);
      });

    await request(app.getHttpServer())
      .get(`/videos/${created.body.publicId}/download`)
      .set('Authorization', `Bearer ${owner.access_token}`)
      .expect(200)
      .expect((res) => {
        expect(res.body.expiresIn).toBe(900);
      });

    await request(app.getHttpServer())
      .get(`/videos/${created.body.publicId}/playback`)
      .expect(401);

    await request(app.getHttpServer())
      .delete(`/videos/${created.body.publicId}`)
      .set('Authorization', `Bearer ${owner.access_token}`)
      .expect(409);
  });

  it('DELETE removes a draft and a second delete is 404', async () => {
    const { access_token } = await login('videos-delete@example.com');
    const created = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${access_token}`)
      .send({
        fileName: 'gone.mp4',
        contentType: 'video/mp4',
        byteSize: 4,
        title: 'Gone',
      })
      .expect(201);
    expect(created.body.title).toBe('Gone');

    await request(app.getHttpServer())
      .delete(`/videos/${created.body.publicId}`)
      .set('Authorization', `Bearer ${access_token}`)
      .expect(204);

    await request(app.getHttpServer())
      .delete(`/videos/${created.body.publicId}`)
      .set('Authorization', `Bearer ${access_token}`)
      .expect(404);
  });

  it('rejects a part list that does not match the file size', async () => {
    const { access_token } = await login('videos-parts@example.com');
    const created = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${access_token}`)
      .send({ fileName: 'big.mp4', contentType: 'video/mp4', byteSize: 8 })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/videos/${created.body.publicId}/complete`)
      .set('Authorization', `Bearer ${access_token}`)
      .send({
        uploadId: created.body.uploadId,
        parts: [
          { partNumber: 1, etag: '"a"' },
          { partNumber: 2, etag: '"b"' },
        ],
      })
      .expect(400)
      .expect((res) => {
        expect(res.body.error).toBe('VALIDATION_ERROR');
      });
  });
});
