import { DomainException } from '../../common/exceptions/domain.exception';

export class ChannelNotFoundException extends DomainException {
  constructor() {
    super('CHANNEL_NOT_FOUND', 404, 'Channel not found');
  }
}

export class VideoNotFoundException extends DomainException {
  constructor() {
    super('VIDEO_NOT_FOUND', 404, 'Video not found');
  }
}

export class VideoNotDraftException extends DomainException {
  constructor() {
    super('VIDEO_NOT_DRAFT', 409, 'Video upload is no longer a draft');
  }
}

export class VideoNotReadyException extends DomainException {
  constructor() {
    super('VIDEO_NOT_READY', 409, 'Video is not ready');
  }
}

export class StorageUnavailableException extends DomainException {
  constructor() {
    super('STORAGE_UNAVAILABLE', 503, 'Storage is unavailable');
  }
}

export class QueueUnavailableException extends DomainException {
  constructor() {
    super('QUEUE_UNAVAILABLE', 503, 'Queue is unavailable');
  }
}

export class InvalidUploadPartsException extends DomainException {
  constructor() {
    super(
      'VALIDATION_ERROR',
      400,
      'Part list does not match the declared file size',
    );
  }
}
