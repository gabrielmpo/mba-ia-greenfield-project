import { DataSource, Repository } from 'typeorm';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { Video } from './video.entity';

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let users: Repository<User>;
  let channels: Repository<Channel>;
  let videos: Repository<Video>;

  beforeAll(async () => {
    dataSource = createTestDataSource([User, Channel, Video]);
    await dataSource.initialize();
    users = dataSource.getRepository(User);
    channels = dataSource.getRepository(Channel);
    videos = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  async function createChannel(): Promise<Channel> {
    const user = await users.save(
      users.create({
        email: `video-${Date.now()}-${Math.random()}@example.com`,
        password: 'hashed',
      }),
    );
    return channels.save(
      channels.create({
        name: 'Owner',
        nickname: `nick${Date.now()}${Math.floor(Math.random() * 1000)}`.slice(
          0,
          50,
        ),
        user_id: user.id,
      }),
    );
  }

  it('defaults to draft and stores jsonb metadata', async () => {
    const channel = await createChannel();
    const saved = await videos.save(
      videos.create({
        public_id: 'abc123def456ghi789jk',
        title: 'Clip',
        channel_id: channel.id,
        original_key: 'videos/x/original',
        file_name: 'clip.mp4',
        content_type: 'video/mp4',
        byte_size: '10',
        metadata: { width: 320, height: 240, codec: 'h264' },
      }),
    );

    const found = await videos.findOneByOrFail({ id: saved.id });
    expect(found.status).toBe('draft');
    expect(found.duration_seconds).toBeNull();
    expect(found.metadata).toEqual({ width: 320, height: 240, codec: 'h264' });
  });

  it('rejects a duplicate public id', async () => {
    const channel = await createChannel();
    const base = {
      title: 'Clip',
      channel_id: channel.id,
      original_key: 'videos/x/original',
      file_name: 'clip.mp4',
      content_type: 'video/mp4',
      byte_size: '10',
      public_id: 'samepublicid123456789',
    };
    await videos.save(videos.create(base));
    await expect(
      videos.save(
        videos.create({ ...base, original_key: 'videos/y/original' }),
      ),
    ).rejects.toThrow();
  });

  it('rejects a channel id that does not exist', async () => {
    await expect(
      videos.save(
        videos.create({
          public_id: 'missingchannel1234567',
          title: 'Clip',
          channel_id: '00000000-0000-4000-8000-000000000000',
          original_key: 'videos/x/original',
          file_name: 'clip.mp4',
          content_type: 'video/mp4',
          byte_size: '10',
        }),
      ),
    ).rejects.toThrow();
  });
});
