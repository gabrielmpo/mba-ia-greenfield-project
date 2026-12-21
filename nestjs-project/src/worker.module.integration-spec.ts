import { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { Channel } from './channels/entities/channel.entity';
import { User } from './users/entities/user.entity';
import { Video } from './videos/entities/video.entity';
import { VideoProcessor } from './videos/video.processor';
import { WorkerModule } from './worker.module';

describe('WorkerModule (integration)', () => {
  let app: INestApplicationContext | undefined;

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it('boots the worker context, loads Channel#user metadata, and resolves repositories', async () => {
    app = await NestFactory.createApplicationContext(WorkerModule);

    const dataSource = app.get(DataSource);
    expect(dataSource.isInitialized).toBe(true);
    expect(dataSource.hasMetadata(User)).toBe(true);
    expect(dataSource.hasMetadata(Channel)).toBe(true);
    expect(dataSource.hasMetadata(Video)).toBe(true);
    expect(
      dataSource.getMetadata(Channel).findRelationWithPropertyPath('user'),
    ).toBeDefined();

    expect(app.get(VideoProcessor)).toBeInstanceOf(VideoProcessor);
    expect(app.get<Repository<User>>(getRepositoryToken(User))).toBeInstanceOf(
      Repository,
    );
    expect(
      app.get<Repository<Channel>>(getRepositoryToken(Channel)),
    ).toBeInstanceOf(Repository);
    expect(
      app.get<Repository<Video>>(getRepositoryToken(Video)),
    ).toBeInstanceOf(Repository);

    await expect(
      dataSource.getRepository(Channel).find({
        take: 1,
        relations: { user: true },
      }),
    ).resolves.toEqual(expect.any(Array));
  }, 30000);
});
