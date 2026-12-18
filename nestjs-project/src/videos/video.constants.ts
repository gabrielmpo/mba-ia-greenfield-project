export const VIDEO_PROCESSING_QUEUE = 'video-processing';
export const VIDEO_PROCESS_JOB = 'process';

export const VIDEO_STATUSES = [
  'draft',
  'processing',
  'ready',
  'error',
] as const;

export type VideoStatus = (typeof VIDEO_STATUSES)[number];

export interface VideoMetadata {
  width: number;
  height: number;
  codec: string;
}

export interface VideoView {
  id: string;
  publicId: string;
  title: string;
  status: VideoStatus;
  fileName: string;
  contentType: string;
  byteSize: number;
  durationSeconds: number | null;
  metadata: VideoMetadata | null;
  failureReason: string | null;
  thumbnailUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface VideoUploadView {
  id: string;
  publicId: string;
  title: string;
  status: 'draft';
  uploadId: string;
  partSize: number;
  parts: { partNumber: number; url: string }[];
}

export interface SignedUrlView {
  url: string;
  expiresIn: number;
}
