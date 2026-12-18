import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CompleteVideoUploadDto } from './dto/complete-video-upload.dto';
import { CreateVideoUploadDto } from './dto/create-video-upload.dto';
import { VideosService } from './videos.service';
import { SignedUrlView, VideoUploadView, VideoView } from './video.constants';

@ApiTags('videos')
@ApiBearerAuth('access-token')
@Controller('videos')
export class VideosController {
  constructor(private readonly videosService: VideosService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Start a video upload' })
  @ApiResponse({
    status: 201,
    description: 'Draft created and part URLs issued',
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({ status: 401, description: 'Missing or invalid access token' })
  async start(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateVideoUploadDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<VideoUploadView> {
    const created = await this.videosService.startUpload(user.sub, dto);
    res.setHeader('Location', `/videos/${created.publicId}`);
    return created;
  }

  @Post(':publicId/complete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Complete a multipart upload and enqueue processing',
  })
  @ApiResponse({ status: 200, description: 'Video is processing' })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video is not a draft',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  complete(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
    @Body() dto: CompleteVideoUploadDto,
  ): Promise<VideoView> {
    return this.videosService.completeUpload(user.sub, publicId, dto);
  }

  @Delete(':publicId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Cancel a draft upload' })
  @ApiResponse({ status: 204, description: 'Draft deleted' })
  @ApiResponse({
    status: 409,
    description: 'Video is not a draft',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  remove(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<void> {
    return this.videosService.deleteDraft(user.sub, publicId);
  }

  @Get(':publicId/playback')
  @ApiOperation({ summary: 'Presigned playback URL for a ready video' })
  @ApiResponse({ status: 200, description: 'Playback URL' })
  @ApiResponse({
    status: 409,
    description: 'Video is not ready',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  playback(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<SignedUrlView> {
    return this.videosService.createPlaybackUrl(user.sub, publicId);
  }

  @Get(':publicId/download')
  @ApiOperation({ summary: 'Presigned download URL for a ready video' })
  @ApiResponse({ status: 200, description: 'Download URL' })
  download(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<SignedUrlView> {
    return this.videosService.createDownloadUrl(user.sub, publicId);
  }

  @Get(':publicId')
  @ApiOperation({ summary: 'Read the owner view of a video' })
  @ApiResponse({ status: 200, description: 'Video status' })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  findOne(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<VideoView> {
    return this.videosService.getForOwner(user.sub, publicId);
  }
}
