import { Injectable } from '@nestjs/common';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { VideoMetadata } from './video.constants';

const execFileAsync = promisify(execFile);

export const VIDEO_MEDIA_RUNNER = Symbol('VIDEO_MEDIA_RUNNER');

export interface ProbeResult {
  durationSeconds: number;
  metadata: VideoMetadata;
}

export interface VideoMediaRunner {
  probe(filePath: string): Promise<ProbeResult>;
  thumbnail(filePath: string, outputPath: string): Promise<void>;
}

interface FfprobeJson {
  format?: { duration?: string };
  streams?: Array<{
    codec_type?: string;
    width?: number;
    height?: number;
    codec_name?: string;
  }>;
}

@Injectable()
export class SystemVideoMediaRunner implements VideoMediaRunner {
  async probe(filePath: string): Promise<ProbeResult> {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      filePath,
    ]);
    const parsed = JSON.parse(stdout) as FfprobeJson;
    const duration = Number(parsed.format?.duration);
    const stream = parsed.streams?.find((item) => item.codec_type === 'video');
    if (
      !Number.isFinite(duration) ||
      duration <= 0 ||
      !stream ||
      typeof stream.width !== 'number' ||
      typeof stream.height !== 'number' ||
      !stream.codec_name
    ) {
      throw new Error('File has no readable video stream');
    }
    return {
      durationSeconds: duration,
      metadata: {
        width: stream.width,
        height: stream.height,
        codec: stream.codec_name,
      },
    };
  }

  async thumbnail(filePath: string, outputPath: string): Promise<void> {
    await execFileAsync('ffmpeg', [
      '-y',
      '-i',
      filePath,
      '-vf',
      'thumbnail',
      '-frames:v',
      '1',
      outputPath,
    ]);
  }
}
