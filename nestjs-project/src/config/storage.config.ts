import { registerAs } from '@nestjs/config';

export const MAX_VIDEO_BYTES = 10_737_418_240;
export const PART_SIZE_BYTES = 16_777_216;

export default registerAs('storage', () => ({
  endpoint: process.env.S3_ENDPOINT || 'http://minio:9000',
  publicEndpoint: process.env.S3_PUBLIC_ENDPOINT || 'http://minio:9000',
  region: process.env.S3_REGION || 'us-east-1',
  bucket: process.env.S3_BUCKET || 'streamtube',
  accessKey: process.env.S3_ACCESS_KEY ?? '',
  secretKey: process.env.S3_SECRET_KEY ?? '',
  forcePathStyle: (process.env.S3_FORCE_PATH_STYLE ?? 'true') !== 'false',
  playbackTtlSeconds: parseInt(
    process.env.PLAYBACK_URL_TTL_SECONDS || '3600',
    10,
  ),
  downloadTtlSeconds: parseInt(
    process.env.DOWNLOAD_URL_TTL_SECONDS || '900',
    10,
  ),
  uploadPartTtlSeconds: parseInt(
    process.env.UPLOAD_PART_URL_TTL_SECONDS || '21600',
    10,
  ),
  maxVideoBytes: parseInt(
    process.env.MAX_VIDEO_BYTES || String(MAX_VIDEO_BYTES),
    10,
  ),
  partSizeBytes: parseInt(
    process.env.PART_SIZE_BYTES || String(PART_SIZE_BYTES),
    10,
  ),
}));
