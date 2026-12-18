import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { MAX_VIDEO_BYTES } from '../../config/storage.config';

export class CreateVideoUploadDto {
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  // Filenames cannot contain slashes or ASCII control characters.
  // eslint-disable-next-line no-control-regex
  @Matches(/^[^/\\\u0000-\u001F]+$/)
  fileName: string;

  @IsString()
  @Matches(/^video\/[A-Za-z0-9.+-]+$/)
  contentType: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_VIDEO_BYTES)
  byteSize: number;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  title?: string;
}
