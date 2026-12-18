# Phase 03 — Upload e Processamento de Vídeos

## Objective

Let an authenticated channel owner upload a video of up to 10 GiB directly to MinIO, process it in a separate worker, and obtain owner-only playback and download URLs once processing has produced a duration and a thumbnail.

---

## Step Implementations

### SI-03.1 — Dependencies, Configuration, and Compose Services

**Description:** Install the Phase 03 packages, add storage and queue config namespaces, and add Redis and MinIO to Compose. The API image stays without FFmpeg.

**Technical actions:**

- Install in `nestjs-project`: `@nestjs/bullmq@11.0.5`, `bullmq@6.7.14`, `ioredis@5.11.1`, `@aws-sdk/client-s3@3.1190.0`, `@aws-sdk/s3-request-presigner@3.1190.0`, `nanoid@5.1.16`
- Create `src/config/storage.config.ts` with `registerAs('storage', ...)` and `src/config/queue.config.ts` with `registerAs('queue', ...)`. Storage reads `S3_ENDPOINT` (default `http://minio:9000`), `S3_PUBLIC_ENDPOINT` (default `http://minio:9000`), `S3_REGION` (default `us-east-1`), `S3_BUCKET` (default `streamtube`), `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_FORCE_PATH_STYLE` (default `true`), `PLAYBACK_URL_TTL_SECONDS` (default `3600`), `DOWNLOAD_URL_TTL_SECONDS` (default `900`), `UPLOAD_PART_URL_TTL_SECONDS` (default `21600`), `MAX_VIDEO_BYTES` (default `10737418240`), `PART_SIZE_BYTES` (default `16777216`). Queue reads `REDIS_HOST` (default `redis`) and `REDIS_PORT` (default `6379`)
- Extend `src/config/env.validation.ts` with those variables. `S3_ACCESS_KEY` and `S3_SECRET_KEY` are required. Load both factories from `ConfigModule.forRoot`. Document them in `.env.example`, including that a browser on the host must set `S3_PUBLIC_ENDPOINT=http://localhost:9000` while server-side calls keep `S3_ENDPOINT=http://minio:9000`
- Add Compose services `redis` (`redis:7`) and `minio` (`quay.io/minio/minio`, `server /data --console-address ":9001"`, API port 9000, console port 9001, a data volume). `nestjs-api` depends on both being healthy, plus the existing `db`

**Dependencies:** None

**Acceptance criteria:**

- The API process starts when the new variables are set, and `GET /` still returns 200
- Starting without `S3_ACCESS_KEY` fails Joi validation and the process does not listen
- `docker compose ps` shows `redis` and `minio` running, and MinIO's API port accepts a connection on the Compose network

---

### SI-03.2 — Video Entity and VideosModule

**Description:** Persist the video row, owned by the user's channel, with the processing status and the public id kept apart from the UUID primary key.

**Technical actions:**

- Create `src/videos/entities/video.entity.ts` as `@Entity('videos')`. Columns: `id` uuid PK generated; `public_id` varchar(21) unique; `title` varchar(255) not null; `channel_id` uuid FK to `channels`; `status` varchar constrained to `draft`, `processing`, `ready`, `error`, default `draft`; `original_key` varchar not null; `thumbnail_key` varchar null; `upload_id` varchar null; `file_name` varchar(255) not null; `content_type` varchar not null; `byte_size` bigint not null; `duration_seconds` double precision null; `metadata` jsonb null; `failure_reason` text null; `created_at`; `updated_at`
- Map many-to-one to `Channel` with `@JoinColumn({ name: 'channel_id' })`. The object prefix is `videos/{id}/original` and `videos/{id}/thumbnail.jpg`, using the UUID, not `public_id`
- Generate the migration with `npm run migration:generate -- src/database/migrations/CreateVideos` and check the unique index on `public_id`, the FK, and the `jsonb` column
- Create `src/videos/videos.module.ts` importing `TypeOrmModule.forFeature([Video])` and exporting that TypeOrm module. Register `VideosModule` in `AppModule`

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/entities/video.entity.integration-spec.ts` | Integration | Unique `public_id`, FK to channel, default `draft`, null duration and metadata, jsonb round-trip |
| `src/videos/videos.module.spec.ts` | Unit | Module compiles with `TypeOrmModule.forFeature` |

**Dependencies:** SI-03.1

**Acceptance criteria:**

- `npm run migration:run` creates `videos` with the columns and the unique `public_id` index
- Inserting two videos with the same `public_id` fails with a unique violation
- A new row reads back with `status = draft` and null `duration_seconds` and `metadata`
- Inserting a video whose `channel_id` does not exist fails the foreign key

---

### SI-03.3 — Storage Service

**Description:** Wrap the S3 client for MinIO: multipart control plane, presigned part and GET URLs, thumbnail put, and bucket bootstrap. File bytes are not accepted by this service.

**Technical actions:**

- Create `src/storage/storage.module.ts` and `StorageService`. Build two `S3Client` instances from the storage config, both with `region`, credentials, `endpoint`, and `forcePathStyle`. The internal client uses `S3_ENDPOINT`. The presigning client uses `S3_PUBLIC_ENDPOINT`
- On module init, `HeadBucket` the configured bucket and `CreateBucket` when it is missing. Put a bucket CORS rule that allows `GET`, `PUT`, and `HEAD` and exposes `ETag`
- Implement `createMultipartUpload(key, contentType)`, `presignUploadPart({ key, uploadId, partNumber, expiresIn })` via `UploadPartCommand` and `getSignedUrl`, `completeMultipartUpload({ key, uploadId, parts })` with `CompleteMultipartUploadCommand`, and `abortMultipartUpload`
- Implement `presignGetObject({ key, expiresIn, responseContentDisposition })` via `GetObjectCommand`, and `putObject` for the thumbnail bytes the worker already holds in memory

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/storage/storage.module.spec.ts` | Unit | Module compiles |
| `src/storage/storage.service.integration-spec.ts` | Integration | Against real MinIO: create multipart, PUT one small part with the presigned URL, complete, GET a range returns 206, abort leaves no object |

**Dependencies:** SI-03.1

**Acceptance criteria:**

- A presigned part URL PUT from inside the Compose network stores a part, and complete produces an object that `HeadObject` can see
- `GET` of the presigned URL with `Range: bytes=0-0` returns 206 and `Content-Range`
- Aborting an incomplete upload removes it from the bucket's incomplete list

---

### SI-03.4 — Video Processing Queue

**Description:** Register the BullMQ queue the API publishes to. This module does not register a processor.

**Technical actions:**

- Create `src/queue/queue.module.ts`. `BullModule.forRootAsync` reads `queue` config `host` and `port`. `BullModule.registerQueue({ name: 'video-processing' })`. Export the registered queue
- Define the job name `process` and the payload type `{ videoId: string }` in `src/queue/video-processing.job.ts`. Default job options on the queue: `attempts: 3`, `backoff: { type: 'exponential', delay: 1000 }`
- Import `QueueModule` from `AppModule`. Do not add a `@Processor` provider here

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/queue/queue.module.spec.ts` | Unit | Module compiles with `forRootAsync` and `registerQueue` |
| `src/queue/video-processing.queue.integration-spec.ts` | Integration | `queue.add('process', { videoId }, { jobId: videoId })` is readable from Redis; a second add with the same `jobId` does not create a second job |

**Dependencies:** SI-03.1

**Acceptance criteria:**

- Adding a `process` job against the Compose Redis leaves one waiting job whose data is `{ videoId }` and whose id equals that video id
- Adding again with the same `jobId` leaves the waiting set at one job

---

### SI-03.5 — Start Multipart Upload

**Description:** The owner starts an upload. The API inserts a `draft` row and returns presigned part URLs. The file body never hits Nest.

**Technical actions:**

- Create `CreateVideoUploadDto`: `fileName` string 1–255, no path separators or control characters; `contentType` matching `^video\/[A-Za-z0-9.+-]+$`; `byteSize` integer from 1 through `MAX_VIDEO_BYTES` (10737418240); `title` optional string 1–255. When `title` is omitted, derive it from `fileName` by removing the extension and trimming; if that result is empty, use `video`. Truncate to 255 characters
- Create domain exceptions `ChannelNotFoundException` (404 `CHANNEL_NOT_FOUND`) and reuse the Phase 02 `DomainException` base. `VideosService.startUpload` loads the channel by `user_id = currentUser.sub`. Missing channel throws `ChannelNotFoundException`
- Generate `public_id` with `nanoid()` (default 21). On unique violation, try again up to five times, then fail the request. Insert the row as `draft` with `original_key = videos/{id}/original`, `byte_size`, `file_name`, `content_type`, and the `upload_id` returned by `createMultipartUpload`
- `partCount = ceil(byteSize / PART_SIZE_BYTES)`. Presign every part from 1 to `partCount` with `UPLOAD_PART_URL_TTL_SECONDS`. Return them from `POST /videos`
- Add `VideosController` `@Controller('videos')` and `POST /`. `@HttpCode(201)`. `@CurrentUser()` supplies the JWT payload. Register `StorageModule` and `UsersModule` on `VideosModule`. The global `JwtAuthGuard` already requires authentication; do not mark the route `@Public()`

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/videos.service.spec.ts` | Unit | Missing channel throws; public-id collision retries once and saves |
| `src/videos/videos.service.integration-spec.ts` | Integration | Real DB and MinIO: draft row, `upload_id` stored, part count matches `byteSize` |
| `test/videos.e2e-spec.ts` | E2E | `POST /videos` 201, 400 validation, 401 without a token |

**Dependencies:** SI-03.2, SI-03.3

**Acceptance criteria:**

- `POST /videos` with a confirmed user's bearer token, `fileName`, `contentType: video/mp4`, and `byteSize` within the cap returns 201, `Location: /videos/{publicId}`, and `{ id, publicId, title, status: "draft", uploadId, partSize, parts }`
- Omitting `title` stores a title taken from `fileName` without its extension (`clip.mp4` → `clip`). Sending `title` stores that value instead
- The same call with `contentType: text/plain` or `byteSize` above 10737418240 returns 400 with `VALIDATION_ERROR`
- `POST /videos` without `Authorization` returns 401
- The Nest process does not receive the video bytes; the response URLs are absolute URLs whose host is `S3_PUBLIC_ENDPOINT`

---

### SI-03.6 — Complete Upload and Enqueue

**Description:** The owner submits part ETags. The API assembles the object and enqueues processing. A repeated call does not enqueue a second job.

**Technical actions:**

- Create `CompleteVideoUploadDto`: `uploadId` non-empty string; `parts` array of `{ partNumber, etag }`, length equal to the part count implied by `byte_size`, part numbers exactly `1..partCount`
- `VideosService.completeUpload` loads the video by `public_id`. Missing or not owned by `currentUser.sub` throws `VideoNotFoundException` (404 `VIDEO_NOT_FOUND`). Status other than `draft` throws `VideoNotDraftException` (409 `VIDEO_NOT_DRAFT`), except status `processing` with the same stored `upload_id`, which returns the current video and does not call the queue again
- Call `completeMultipartUpload`. Then `queue.add('process', { videoId: video.id }, { jobId: video.id, attempts: 3, backoff: { type: 'exponential', delay: 1000 } })`. Only after `add` resolves, set `status` to `processing`. If `add` throws, leave `draft` and throw `QueueUnavailableException` (503 `QUEUE_UNAVAILABLE`). If the storage complete fails, throw `StorageUnavailableException` (503 `STORAGE_UNAVAILABLE`) and leave `draft`
- Add `POST /videos/:publicId/complete` returning 200 and the video representation (`id`, `publicId`, `title`, `status`, `fileName`, `contentType`, `byteSize`, `durationSeconds`, `metadata`, `failureReason`)

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/videos.service.spec.ts` | Unit | Non-owner throws not-found; non-draft throws not-draft; enqueue failure leaves the status unchanged in the unit's repository mock |
| `src/videos/videos.service.integration-spec.ts` | Integration | Real MinIO and Redis: after a real one-part upload, complete sets `processing` and one job with `jobId` = video id; a second complete does not add a job |
| `test/videos.e2e-spec.ts` | E2E | Complete 200, 404 for another user, 409 when status is not draft, 400 for a bad part list |

**Dependencies:** SI-03.4, SI-03.5

**Acceptance criteria:**

- `POST /videos/:publicId/complete` with the upload id and the ETags from a finished upload returns 200 with `status: "processing"`
- One job exists on `video-processing` with `jobId` equal to the video UUID and data `{ videoId }`
- Repeating that complete call returns 200 with `status: "processing"` and still one job
- The owner calling complete on a `ready` or `error` video returns 409 with `VIDEO_NOT_DRAFT`
- Another authenticated user calling complete returns 404 with `VIDEO_NOT_FOUND`
- When `queue.add` fails, the response is 503 with `QUEUE_UNAVAILABLE` and the row is still `draft`
- When MinIO rejects the complete call, the response is 503 with `STORAGE_UNAVAILABLE` and the row is still `draft`

---

### SI-03.7 — Delete a Draft Upload

**Description:** The owner can cancel an in-progress upload. The multipart upload is aborted and the row is removed. Other statuses are not deletable in this phase.

**Technical actions:**

- `VideosService.deleteDraft` uses the same lookup as complete: unknown or not owned → `VideoNotFoundException`. Status other than `draft` → `VideoNotDraftException`
- When `upload_id` is set, call `abortMultipartUpload` for `original_key`. Then delete the row
- Add `DELETE /videos/:publicId` with `@HttpCode(204)` and an empty body

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/videos.service.integration-spec.ts` | Integration | Abort plus delete removes the row and the incomplete upload; `ready` is not deleted |
| `test/videos.e2e-spec.ts` | E2E | `DELETE` draft returns 204; second delete returns 404; delete of a non-draft returns 409 |

**Dependencies:** SI-03.5

**Acceptance criteria:**

- `DELETE /videos/:publicId` on the owner's `draft` returns 204 with no body, and `GET` of that public id returns 404
- The incomplete multipart upload for that key is gone from MinIO
- `DELETE` on a `processing`, `ready`, or `error` video returns 409 with `VIDEO_NOT_DRAFT` and the row remains

---

### SI-03.8 — Read Video Status

**Description:** The owner polls the video. This is how the client sees `processing`, `ready`, and `error`. It is not a public watch page.

**Technical actions:**

- `VideosService.getForOwner` applies the same not-found rule (missing or not owned). Return the representation used by complete, including `title`, plus `thumbnailUrl` and `createdAt` / `updatedAt`
- When `status` is `ready`, set `thumbnailUrl` to a presigned GET of `thumbnail_key` with `PLAYBACK_URL_TTL_SECONDS`. Otherwise `thumbnailUrl` is null. Do not include storage keys or `upload_id`
- Add `GET /videos/:publicId` returning 200

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/videos.service.spec.ts` | Unit | Non-owner is not-found; ready includes a thumbnail URL; draft has a null thumbnail URL |
| `test/videos.e2e-spec.ts` | E2E | Owner `GET` returns the status; another user gets 404; no token gets 401 |

**Dependencies:** SI-03.3, SI-03.5

**Acceptance criteria:**

- `GET /videos/:publicId` as the owner returns 200 with `status` and null `durationSeconds` while the row is `draft` or `processing`
- After the row is `ready`, the same GET includes numeric `durationSeconds`, `metadata` with `width`, `height`, and `codec`, and a non-empty `thumbnailUrl`
- A different authenticated user receives 404 `VIDEO_NOT_FOUND`

---

### SI-03.9 — Playback and Download URLs

**Description:** The owner of a `ready` video receives a one-hour playback URL and a 15-minute download URL. Storage performs the byte transfer, including HTTP 206 for ranged playback.

**Technical actions:**

- `VideosService.createPlaybackUrl` and `createDownloadUrl` use the owner lookup. Status other than `ready` throws `VideoNotReadyException` (409 `VIDEO_NOT_READY`)
- Playback calls `presignGetObject` on `original_key` with `expiresIn` 3600 and no content disposition
- Download calls `presignGetObject` with `expiresIn` 900 and `ResponseContentDisposition` set to `attachment` plus the sanitized `file_name`. The client is expected to GET the whole object so S3 applies that header (overrides are defined for 200, not for 206)
- Add `GET /videos/:publicId/playback` and `GET /videos/:publicId/download`, both 200 `{ url, expiresIn }`

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/videos.service.spec.ts` | Unit | Not ready throws; ready returns the configured TTL |
| `src/videos/videos.service.integration-spec.ts` | Integration | Presigned playback URL with `Range` returns 206 from MinIO; download URL without `Range` returns 200 and `Content-Disposition` containing `attachment` |
| `test/videos.e2e-spec.ts` | E2E | Owner + ready returns 200; owner + draft returns 409; other user returns 404; no token returns 401 |

**Dependencies:** SI-03.3, SI-03.5

**Acceptance criteria:**

- `GET /videos/:publicId/playback` as the owner of a `ready` video returns 200 `{ url, expiresIn: 3600 }`
- A ranged GET of that `url` against MinIO returns 206
- `GET /videos/:publicId/download` returns 200 `{ url, expiresIn: 900 }`, and a full GET of that URL returns `Content-Disposition` containing `attachment`
- The owner of a `draft`, `processing`, or `error` video receives 409 `VIDEO_NOT_READY`
- A request with no bearer token receives 401. A non-owner receives 404 `VIDEO_NOT_FOUND`

---

### SI-03.10 — Worker Process Bootstrap

**Description:** Run a second Compose service that boots Nest without HTTP and is the only process that registers the video processor.

**Technical actions:**

- Add `nestjs-project/Dockerfile.worker` from `node:25.6.0-slim`, installing `ffmpeg` (provides `ffmpeg` and `ffprobe`), `procps`, and `curl`. Same workdir and non-root user pattern as `Dockerfile.dev`. Do not add FFmpeg to `Dockerfile.dev`
- Add Compose service `video-worker` built from that Dockerfile, source mounted like `nestjs-api`, no published port 3000, depending on healthy `db`, `redis`, and `minio`. Set `REQUIRE_FFMPEG=1` on that service only
- Create `src/worker.ts` calling `NestFactory.createApplicationContext(WorkerModule)` and keeping the process alive until `app.close()` on shutdown signals
- Create `src/worker.module.ts` importing the same config, TypeORM, `QueueModule`, `StorageModule`, and `VideosModule`, and providing `VideoProcessor` (implemented in SI-03.11). `AppModule` must not provide `VideoProcessor`

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/worker.module.spec.ts` | Unit | `WorkerModule` compiles and can resolve `VideoProcessor`; `AppModule` provider list does not include it |

**Dependencies:** SI-03.2, SI-03.3, SI-03.4

**Acceptance criteria:**

- `video-worker` reaches a running state and `ffprobe -version` succeeds inside that container
- `ffprobe` is not installed in the `nestjs-api` image
- The API process can enqueue a job while it has no `@Processor('video-processing')` provider

---

### SI-03.11 — Probe, Thumbnail, and Terminal Status

**Description:** The worker reads the original from MinIO, stores duration and stream metadata, writes one JPEG thumbnail, and moves the row to `ready` or `error`.

**Technical actions:**

- Implement `VideoProcessor` as `@Processor('video-processing')` extending `WorkerHost`. `process` loads the video by id. If status is `ready` or `error`, return without new work (`error` throws `UnrecoverableError` so BullMQ does not retry). If status is not `processing`, throw `UnrecoverableError`
- Download `original_key` to a temp file with the internal S3 client (`GetObject` stream). Run `ffprobe -v error -print_format json -show_format -show_streams`. Read `format.duration` and, from the first stream with `codec_type` `video`, `width`, `height`, and `codec_name`
- Run `ffmpeg` with the `thumbnail` filter and a single JPEG frame. `putObject` that image to `thumbnail_key` (`videos/{id}/thumbnail.jpg`). Then set `duration_seconds`, `metadata` `{ width, height, codec }`, `thumbnail_key`, and `status` `ready`, and clear `failure_reason`
- When ffprobe exits non-zero, the JSON has no format duration, or there is no video stream, throw `UnrecoverableError`. On `@OnWorkerEvent('failed')`, if the error is that unrecoverable case or `attemptsMade` has reached `attempts`, set `status` `error` and `failure_reason` to a truncated message. Leave the original object in place. Do not set `error` on an earlier attempt. Do not call `queue.add` for a video already in `error`

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/video.processor.spec.ts` | Unit | Injected runner: success writes duration, metadata, thumbnail key, and `ready`; no video stream throws `UnrecoverableError` and does not set `ready`; a thrown transient error does not set `error` inside `process` |
| `src/videos/video.processor.integration-spec.ts` | Integration | With `REQUIRE_FFMPEG=1`, ffmpeg builds a one-second sample, the processor stores a duration and a JPEG in MinIO and sets `ready`; a non-video object ends `error` with the original still present. Without `REQUIRE_FFMPEG`, the spec skips |

**Dependencies:** SI-03.6, SI-03.10

**Acceptance criteria:**

- After a valid upload completes, the worker sets `status` to `ready`, `duration_seconds` greater than 0, and `metadata` containing numeric `width` and `height` and a string `codec`
- `HeadObject` on `videos/{id}/thumbnail.jpg` succeeds and the object is a JPEG
- A completed upload whose object is not a video ends as `error`, the original object still exists, and the job is not waiting again
- Killing the worker once during ffprobe leaves the row `processing` until retries finish; the third failure sets `error`
- No HTTP route in this phase accepts a video id in `error` and enqueues `process` again

---

## Technical Specifications

### Data Model

#### Video

| Column | Type | Constraints | Notes |
|--------|------|-------------|-------|
| id | uuid | PK, generated | Object prefix uses this value |
| public_id | varchar(21) | unique, not null | `nanoid()` default alphabet and length. URL segment |
| title | varchar(255) | not null | From the request, or `fileName` without its extension |
| channel_id | uuid | FK → channels.id, not null | Owner's channel |
| status | varchar | not null, default `draft`, check in `draft`,`processing`,`ready`,`error` | `ready` is processed, not published |
| original_key | varchar | not null | `videos/{id}/original` |
| thumbnail_key | varchar | null | `videos/{id}/thumbnail.jpg` once written |
| upload_id | varchar | null | Multipart upload id while `draft` |
| file_name | varchar(255) | not null | Download filename only |
| content_type | varchar | not null | Client-supplied `video/*` |
| byte_size | bigint | not null | Declared size, max 10737418240 |
| duration_seconds | double precision | null | ffprobe `format.duration` |
| metadata | jsonb | null | `{ width, height, codec }` when `ready` |
| failure_reason | text | null | Set only with `error` |
| created_at | timestamptz | not null | |
| updated_at | timestamptz | not null | |

**Relations:** Video → Channel (many-to-one). `channel_id` owns the FK.

**Indexes:** unique (`public_id`); index (`channel_id`)

---

### API Contracts

Inherited error shape from Phase 02: `{ statusCode, error, message }`. `error` is the domain code. Validation failures stay `400` `VALIDATION_ERROR` and are not new catalog rows. Missing or invalid bearer tokens stay the guard's `401`.

#### POST /videos (SI-03.5)

**Request headers:**

- Authorization: Bearer access token
- Content-Type: application/json

**Request body:**

- fileName: string, required — length 1–255, no `/`, `\`, or control characters
- contentType: string, required — matches `^video\/[A-Za-z0-9.+-]+$`
- byteSize: integer, required — 1 through 10737418240
- title: string, optional — length 1–255. When omitted, the stored title is `fileName` without its extension

**Response 201:**

- id: uuid
- publicId: string
- title: string
- status: `"draft"`
- uploadId: string
- partSize: number (16777216)
- parts: `{ partNumber: number, url: string }[]`

**Response headers:**

- Location: `/videos/:publicId`

**Error responses:**

- 400 validation error: body fails the rules above
- 401: missing or invalid access token
- 404 CHANNEL_NOT_FOUND: authenticated user has no channel
- 503 STORAGE_UNAVAILABLE: MinIO rejects `CreateMultipartUpload`

#### POST /videos/:publicId/complete (SI-03.6)

**Request headers:**

- Authorization: Bearer access token
- Content-Type: application/json

**Request body:**

- uploadId: string, required
- parts: array, required — `{ partNumber: integer, etag: string }`, one entry per part, part numbers `1..partCount`

**Response 200:**

- id, publicId, title, status (`processing` on first success), fileName, contentType, byteSize, durationSeconds (null), metadata (null), failureReason (null)

**Error responses:**

- 400 validation error: part list does not match the declared size
- 401: missing or invalid access token
- 404 VIDEO_NOT_FOUND: unknown public id, or the caller does not own it
- 409 VIDEO_NOT_DRAFT: status is `ready` or `error`
- 503 STORAGE_UNAVAILABLE: `CompleteMultipartUpload` fails and the upload was not already completed
- 503 QUEUE_UNAVAILABLE: the object was completed and `queue.add` threw; the row stays `draft`

A second complete while `processing` returns 200 and the current representation.

#### DELETE /videos/:publicId (SI-03.7)

**Request headers:**

- Authorization: Bearer access token

**Response 204:** no body

**Error responses:**

- 401: missing or invalid access token
- 404 VIDEO_NOT_FOUND: unknown public id, already deleted, or not owned
- 409 VIDEO_NOT_DRAFT: status is not `draft`
- 503 STORAGE_UNAVAILABLE: abort call fails

#### GET /videos/:publicId (SI-03.8)

**Request headers:**

- Authorization: Bearer access token

**Response 200:**

- id, publicId, title, status, fileName, contentType, byteSize
- durationSeconds: number or null
- metadata: `{ width: number, height: number, codec: string }` or null
- failureReason: string or null
- thumbnailUrl: string or null (present only when `ready`)
- createdAt, updatedAt: ISO-8601 strings

**Error responses:**

- 401: missing or invalid access token
- 404 VIDEO_NOT_FOUND: unknown public id or not owned

#### GET /videos/:publicId/playback (SI-03.9)

**Request headers:**

- Authorization: Bearer access token

**Response 200:**

- url: string
- expiresIn: `3600`

**Error responses:**

- 401: missing or invalid access token
- 404 VIDEO_NOT_FOUND: unknown public id or not owned
- 409 VIDEO_NOT_READY: owner, and status is not `ready`

#### GET /videos/:publicId/download (SI-03.9)

**Request headers:**

- Authorization: Bearer access token

**Response 200:**

- url: string
- expiresIn: `900`

**Error responses:**

- 401: missing or invalid access token
- 404 VIDEO_NOT_FOUND: unknown public id or not owned
- 409 VIDEO_NOT_READY: owner, and status is not `ready`

---

### Authorization Matrix

The global `JwtAuthGuard` from Phase 02 applies. None of these routes use `@Public()`.

| Endpoint | Public | Authenticated | Role |
|----------|--------|---------------|------|
| POST /videos | | ✓ | owner of the channel created for the token `sub` |
| POST /videos/:publicId/complete | | ✓ | owner of the video's channel |
| DELETE /videos/:publicId | | ✓ | owner, and only while `draft` |
| GET /videos/:publicId | | ✓ | owner |
| GET /videos/:publicId/playback | | ✓ | owner, and only while `ready` |
| GET /videos/:publicId/download | | ✓ | owner, and only while `ready` |

A non-owner is responded to as not found, not as forbidden.

---

### Error Catalog

Phase 02 defined `{ statusCode, error, message }`. This phase adds rows only.

| Code | HTTP | Message | Trigger |
|------|------|---------|---------|
| CHANNEL_NOT_FOUND | 404 | Channel not found | POST /videos when the authenticated user has no channel |
| VIDEO_NOT_FOUND | 404 | Video not found | Any `/videos/:publicId` route when the id is unknown or the caller does not own the video |
| VIDEO_NOT_DRAFT | 409 | Video upload is no longer a draft | POST complete or DELETE when status is not `draft` (complete while `processing` is the idempotent 200 exception) |
| VIDEO_NOT_READY | 409 | Video is not ready | GET playback or download when the owner’s video is not `ready` |
| STORAGE_UNAVAILABLE | 503 | Storage is unavailable | MinIO/S3 control-plane call fails during start, complete, or delete |
| QUEUE_UNAVAILABLE | 503 | Queue is unavailable | `queue.add` throws after the object was assembled; row stays `draft` |

---

### Events/Messages

| Event | Payload | Publisher | Consumer | Delivery |
|-------|---------|-----------|----------|----------|
| `process` on queue `video-processing` | `{ videoId: string }` | `VideosService.completeUpload` | `VideoProcessor` in `video-worker` | ack-required (BullMQ job). `jobId` = `videoId`. `attempts` 3, exponential backoff delay 1000 ms. `UnrecoverableError` skips the rest |

The message does not contain file bytes.

---

## Dependency Map

```
SI-03.1 (no deps)
├── SI-03.2
├── SI-03.3
└── SI-03.4

SI-03.2 + SI-03.3
└── SI-03.5
    ├── SI-03.6
    ├── SI-03.7
    └── SI-03.8

SI-03.4 + SI-03.5
└── SI-03.6

SI-03.3 + SI-03.5
└── SI-03.9

SI-03.2 + SI-03.3 + SI-03.4
└── SI-03.10

SI-03.6 + SI-03.10
└── SI-03.11
```

Linearized order: SI-03.1 → SI-03.2, SI-03.3, SI-03.4 → SI-03.5 → SI-03.6, SI-03.7, SI-03.8, SI-03.9 → SI-03.10 → SI-03.11. SI-03.10 may start as soon as SI-03.2, SI-03.3, and SI-03.4 are done; SI-03.11 waits for SI-03.6 as well.

## Deliverables

- [ ] Owner can start a multipart upload up to 10 GiB and receive presigned part URLs without sending the file through the API
- [ ] Completing the upload stores the object in the private MinIO bucket and enqueues one processing job
- [ ] Cancelling a draft aborts the multipart upload and deletes the row
- [ ] The worker, in its own container, writes duration, `{ width, height, codec }`, and one JPEG thumbnail, then sets `ready` or `error`
- [ ] Owner of a `ready` video can obtain a 1-hour playback URL (ranged GET returns 206 from storage) and a 15-minute download URL
- [ ] `ready` videos are not served to anonymous callers or to other users
- [ ] A video in `error` is not re-queued by any Phase 03 route
- [ ] Redis 7 and MinIO run in Compose; FFmpeg is installed on `video-worker` only
- [ ] All SI tests pass in `nestjs-api` (`docker compose exec nestjs-api npm test`)
- [ ] Processor integration passes in `video-worker` (`docker compose exec -e REQUIRE_FFMPEG=1 video-worker npm test -- --testPathPattern video.processor.integration`)
- [ ] E2E tests pass (`docker compose exec nestjs-api npm run test:e2e`)
- [ ] Type check passes (`docker compose exec nestjs-api npx tsc --noEmit`)
- [ ] Lint passes (`docker compose exec nestjs-api npm run lint`)
- [ ] Project builds (`docker compose exec nestjs-api npm run build`)
