# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

> **Phase:** 03 — Upload e Processamento de Vídeos
> **Status:** Decided (approved)
> **Date:** 2026-12-15
> **Approved:** 2026-12-16

Research for the backend only (`nestjs-project/`). Gabriel approved every recommendation below on 2026-12-16, including TD-09 through TD-12.

Constraints already fixed, and not reopened here:

- The phase capabilities and the 10 GB upload, resume-on-disconnect, background processing, short unique URL, and streaming requirements are in [docs/project-plan.md](../project-plan.md) (Fase 03 and Pontos de Atenção).
- The container diagram ([docs/diagrams/software-arch.mermaid](../diagrams/software-arch.mermaid)) fixes PostgreSQL, object storage as S3 or MinIO, a separate Video Worker container (FFmpeg), and a message queue whose technology is **TBD**. The API publishes a job. The worker reads and writes storage and updates the database. The frontend streams from storage.
- Phase 01 decisions stand: `@nestjs/config` with Joi, namespaced `registerAs` factories. Phase 02 decisions stand (custom JWT guards, and the other auth choices). Their code is not in this tree yet: `nestjs-project/package.json` is still the Phase 01 set, and Fase 03 depends on Fase 02.
- Installed runtime: `@nestjs/common` and `@nestjs/core` **11.1.16**, `@nestjs/platform-express` 11, TypeORM **0.3.28**, `pg` **8.20.0**, PostgreSQL **17** (`compose.yaml`), Node **25.6.0** (`Dockerfile.dev`). No queue client, S3 client, or FFmpeg package is installed. `Dockerfile.dev` installs `procps` and `curl` only.

Versions below were read from the npm registry and from the official docs linked in [References](#references) on 2026-12-15.

---

## TD-01: Queue Technology

**Context:** Fase 03 needs background processing so metadata extraction and thumbnail generation do not block the request. The container diagram labels the message queue **TBD**. The testing guide (`.claude/skills/testing-guide-nestjs-project/references/external-systems.md`) already requires a **real broker in Docker** and uses a BullMQ example only as a sketch, with the technology still TBD. Phase 02 left rate limiting in memory and did not add Redis for auth; that decision stays. The queue is a different subsystem. The job payload is the video id and the object key. The file bytes do not go through the queue.

**Options:**

### Option A: BullMQ on Redis (`@nestjs/bullmq` + Redis)

- Official NestJS integration. Producers call `queue.add`. Consumers extend `WorkerHost` on a `@Processor`. Jobs accept `attempts` and exponential `backoff`. A failed job stays in the failed set unless removed. `UnrecoverableError` skips the remaining attempts. Producers and consumers can run on different nodes, which matches the separate Video Worker container. Nest's install line is `@nestjs/bullmq`, `bullmq`, and `ioredis`.
- **Pros:** First-party NestJS 11 module. Retry, backoff, and permanent failure are queue features, not custom code. The testing guide already describes a real Redis broker and a `video-processing` queue. One Compose service (`redis`) is enough to test publish and consume against real infrastructure.
- **Cons:** New datastore beside PostgreSQL. The job insert is not in the same transaction as the TypeORM video row: if the process crashes after the row commit and before `queue.add`, the row stays `draft` until the complete call is retried. BullMQ 6 also documents a PostgreSQL backend (`createPostgresBackend`); the Nest guide's `backendFactory` wiring ships on the `@nestjs/bullmq` 12 line (Nest 12). The pin below stays on the Redis backend and on `@nestjs/bullmq` 11.0.5, whose peer range is Nest 10 and 11 only.

### Option B: RabbitMQ (`@nestjs/microservices`, `Transport.RMQ`)

- First-party Nest transport. A worker boots with `createMicroservice({ transport: Transport.RMQ })`. Manual ack is `noAck: false`. `nackOnInternalError` can dead-letter a failed message. Packages on the Nest 11.1.16 line: `@nestjs/microservices@11.1.16`, `amqplib@2.4.4`, `amqp-connection-manager@5.0.1`.
- **Pros:** Official transport. Durable queues and a dead-letter exchange are documented. A RabbitMQ container is straightforward to run in Compose and in tests.
- **Cons:** Attempt counts and exponential backoff are broker topology (dead-letter, TTL, retry queues), not a job option. Heavier than this phase needs: one job type (process a video). Another service to operate, with no use yet for general event fan-out.

### Option C: pg-boss on the existing PostgreSQL 17

- `pg-boss@12.42.1` stores jobs in Postgres (`SKIP LOCKED`), with retries, exponential backoff, and a dead letter queue. Engines: Node `>=22.12` (the image is 25.6.0) and PostgreSQL 13+ (Compose is 17). It declares `pg@^8.23.1`; the app range `pg@^8.20.0` allows that, and the lockfile is still 8.20.0.
- **Pros:** No new broker. A job can be created inside a database transaction. Tests reuse the `db` service the project already runs for real. Failure handling (retry, backoff, dead letter) is built in.
- **Cons:** No first-party Nest module. The documented ORM adapters are Drizzle, Knex, Kysely, and Prisma, not TypeORM, so the transactional send is not a drop-in for the repositories this project uses. Queue tables share the application database and have to be isolated in tests. Long FFmpeg work holds a job row for the length of the encode-side read.

### Option D: SQS-compatible queue (AWS SDK + ElasticMQ locally)

- `@aws-sdk/client-sqs@3.1190.0` against Amazon SQS in production and an SQS-compatible broker (ElasticMQ) in Compose. Delivery is at-least-once. A message returns to the queue when the visibility timeout expires. NestJS has no first-party SQS transport (RabbitMQ and Redis do).
- **Pros:** Same client shape locally and on AWS. ElasticMQ runs in Compose, so tests can hit a real endpoint. Dead-letter redrive is an AWS SQS feature.
- **Cons:** Visibility timeout must be longer than the slowest FFmpeg run, or a second worker receives the same video while the first is still reading a multi-gigabyte object. Retries are timeout and redrive policy, not `attempts`. Integration would be a custom provider around the SDK.

**Recommendation:** **Option A (BullMQ on Redis)** — `@nestjs/bullmq@11.0.5` is the Nest 11 release (peers `@nestjs/common` / `@nestjs/core` `^10 || ^11`) and it accepts `bullmq` `^5 || ^6`. Pin `bullmq@6.7.14` (current 6.x, 2026-12-12, Node `>=14.18`) and `ioredis@5.11.1` (satisfies BullMQ 6's `ioredis >= 5` peer; Nest's queues guide tells you to install it). Redis 7 as a Compose service matches the testing guide's real-broker rule and the diagram's separate worker. What we give up is a second datastore and a transactional enqueue. Compensate by leaving the video in `draft` until `queue.add` succeeds, and by using a stable BullMQ job id equal to the video id so a retried complete does not enqueue twice.

**Decision:** A (BullMQ on Redis) — `@nestjs/bullmq@11.0.5`, `bullmq@6.7.14`, `ioredis@5.11.1`, Redis 7. Job id equals the video id.

---

## TD-02: Direct-to-Storage Upload

**Context:** The plan requires uploads up to 10 GB that do not lock the system and that can resume after a dropped connection. Storage is S3-compatible, MinIO locally (diagram: "S3 or MinIO"). The diagram's API → storage relation is labeled "Uploads"; the bytes themselves must not pass through the Nest process. A single `PutObject` is capped at **5 GB** ([Uploading objects](https://docs.aws.amazon.com/AmazonS3/latest/userguide/upload-objects.html)), so one presigned PUT cannot carry the phase's maximum file. Multipart limits: parts of 5 MiB–5 GiB except the last part, up to 10,000 parts, maximum object 48.8 TiB ([Multipart upload limits](https://docs.aws.amazon.com/AmazonS3/latest/userguide/qfacts.html)). A failed part can be retransmitted without retransmitting the others ([Multipart upload overview](https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html)). MinIO's maintainer describes the same presigned-part flow for segmented upload ([minio#11167](https://github.com/minio/minio/issues/11167)). The testing guide's filesystem storage adapter cannot sign S3 URLs; dev and tests need a MinIO service (official image `quay.io/minio/minio`, standalone, S3 API on port 9000). Path-style is MinIO's default bucket access ([Objects and versioning](https://docs.min.io/aistor/administration/objects-and-versioning/)), so the AWS SDK client uses path-style against that endpoint.

Depends on TD-04 for the object key, which must exist before the first part is signed. The video row is created as `draft` when the upload starts (plan: pré-cadastro automático como rascunho ao iniciar o upload), and that id is the key prefix.

**Options:**

### Option A: S3 multipart upload with presigned part URLs

- The API calls `CreateMultipartUpload`, returns a presigned `UploadPart` URL per part (`@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`, `getSignedUrl`), and later calls `CompleteMultipartUpload` with the part numbers and ETags the client collected. The browser PUTs each part straight to MinIO. Resume is "send the failed part again". AWS presigned URLs from the SDK can last up to 7 days.
- **Pros:** The only byte path for a 10 GB object is client → MinIO. One flow covers a short clip (a single last part may be under 5 MiB) and a 10 GB file. Official AWS SDK, same client for MinIO and for S3. Parts retry independently, which is the plan's resume requirement at part granularity.
- **Cons:** The client must keep the upload id and the ETags of finished parts. A dropped connection retries a whole part, not the last byte. The bucket CORS configuration has to expose `ETag`, or the browser cannot read the part ETag it must send back. Incomplete multipart uploads keep their parts until `AbortMultipartUpload` (AWS: complete or abort, or the parts continue to occupy storage).

### Option B: tus protocol (`@tus/server` or tusd) in front of S3

- tus (`@tus/server@2.4.7`, Node `>=20.19`) is a resume protocol: the client records an upload offset and continues after a disconnect. A tus server, or tusd with an S3 store, writes the bytes into the bucket.
- **Pros:** Resume is defined by the protocol, at byte offset, including for clients that already speak tus. The offset survives a browser restart if the client stores the upload URL.
- **Cons:** The bytes cross a server (Nest or tusd) before they reach MinIO. That is the load the 10 GB requirement is written to avoid, and it adds a process the diagram does not show. Two upload implementations to learn (tus and S3) for a single storage backend that already has multipart.

**Recommendation:** **Option A (presigned multipart)** — 10 GB is above the 5 GB single-PUT ceiling, and the part API is what MinIO and S3 both implement. Pin `@aws-sdk/client-s3@3.1190.0` and `@aws-sdk/s3-request-presigner@3.1190.0` together (Node `>=20`, so the 25.6.0 image qualifies). tus resumes more finely and still puts the file through a process. Use multipart for every video so the client has one protocol. Abort the multipart upload when the client cancels, and abort drafts that are never completed, so leftover parts do not sit in the bucket.

**Decision:** A (presigned S3 multipart upload) — `@aws-sdk/client-s3@3.1190.0` and `@aws-sdk/s3-request-presigner@3.1190.0`, path-style against MinIO.

---

## TD-03: How Upload Completion Starts Processing

**Context:** Processing must start after the object exists, not while parts are still in flight. Something has to notice that the upload is finished and publish the job from TD-01. Depends on TD-02.

**Options:**

### Option A: The client calls the API, and the API completes the multipart upload

- The client sends the part list (part number + ETag). The API calls `CompleteMultipartUpload`. On success it enqueues the job and moves the video to `processing`. The video id is the BullMQ job id.
- **Pros:** `CompleteMultipartUpload` already has to run on the API, because the API holds the credentials and the part list ([overview](https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html): the complete request includes each part's ETag). That success is the trigger. No second channel. A retried call with the same job id does not enqueue a second job.
- **Cons:** If the browser dies after the last part and before this call, the object is never assembled and the job never starts. The row stays `draft`. A later retry of the complete call, or an abort of the abandoned upload, is required. The API and the queue are two writes (see TD-01).

### Option B: MinIO bucket notification

- MinIO can publish `s3:ObjectCreated:CompleteMultipartUpload` to a webhook, Redis, AMQP, or PostgreSQL ([bucket notifications](https://github.com/minio/minio/blob/master/docs/bucket/notifications/README.md)). The API or the worker reacts to that event.
- **Pros:** The trigger is the storage system, so a client that disconnects after the complete still results in an event. The same event exists on AWS (S3 event notifications).
- **Cons:** With Option A of TD-02 the API is the component that completes the upload, so it already knows. A notification is a second trigger and will double-enqueue unless every consumer dedupes. Tests must run MinIO's notification target, which the testing guide does not set up. Webhook delivery to the API is another failure mode.

### Option C: Poll until the object exists

- A scheduled scan calls `HeadObject` or lists incomplete uploads and enqueues when the key appears.
- **Pros:** No callback and no notification configuration.
- **Cons:** Delay before processing. Steady load on MinIO. A key appears only after `CompleteMultipartUpload`, so something still has to complete the upload. Polling does not replace that call.

**Recommendation:** **Option A (client complete call)** — the complete request is mandatory for multipart, and it is the moment the object becomes readable. Keep the video in `draft` if enqueue fails, and let the client retry the same complete. Use MinIO notifications only if a later phase needs storage-originated events; they are not required to know that this upload finished.

**Decision:** A (client complete call, then enqueue)

---

## TD-04: Bucket and Object Key Layout

**Context:** Videos and thumbnails share object storage (diagram). Drafts exist before publish, and Fase 04 adds unlisted videos that must not appear in listings. Keys have to be known at `CreateMultipartUpload` (TD-02) and stable for the life of the file. Depends on TD-06 only for whether the prefix is the UUID or the public id; the layout itself does not.

**Options:**

### Option A: One private bucket, one prefix per video

- A single bucket. Keys `videos/{id}/original` and `videos/{id}/thumbnail`. `id` is the video's primary key (TD-06). The bucket stays private. Playback, download, and thumbnail reads use presigned GET (TD-07).
- **Pros:** One Compose bucket, one set of credentials, one prefix to delete with the video. Drafts and future unlisted videos are not anonymously readable. Original and thumbnail stay next to each other.
- **Cons:** Every read, including a later public thumbnail grid (Fase 07), needs a signature from the API. Presigned URLs expire (TD-07).

### Option B: One bucket, private original and public thumbnail prefix

- The original stays private. The thumbnail prefix (or a bucket policy on `*/thumbnail`) allows anonymous GET.
- **Pros:** A home-page grid can use stable thumbnail URLs without signing each cell. Thumbnails are small.
- **Cons:** A draft's thumbnail is world-readable as soon as processing writes it, unless the public prefix is used only after publish. Publish is Fase 04. Guessable keys leak thumbnails of unpublished videos.

### Option C: Two buckets (`videos` and `thumbnails`)

- Separate buckets, separate policies and lifecycle rules.
- **Pros:** A public thumbnail bucket and a private video bucket can be locked down independently. Lifecycle (abort stale multipart uploads) can target the video bucket only.
- **Cons:** Two buckets to create in Compose and in production, two places to delete when a video is removed, and the same draft-leak question as Option B if the thumbnail bucket is public.

**Recommendation:** **Option A (one private bucket, prefix per video)** — Fase 03 creates drafts, and Fase 04 adds unlisted access. A private bucket plus presigned GET covers both without a public object. The extra signing cost shows up when listings need many thumbnail URLs; that is Fase 07, and the API can sign then. Key the prefix by the primary key so the public URL (TD-06) can stay a separate short id.

**Decision:** A (one private bucket, prefix `videos/{id}/`)

---

## TD-05: Worker Process and FFmpeg

**Context:** The diagram already has a Video Worker container, distinct from the API, that consumes the queue, reads and writes storage, and updates PostgreSQL. Fase 03 asks for duration, metadata, and one thumbnail frame. `Dockerfile.dev` is `node:25.6.0-slim` with no FFmpeg. The Nest queues guide uses audio transcoding as the example of work that must leave the user-facing process. Depends on TD-01 (who consumes) and TD-04 (where the file and the thumbnail live).

**Options:**

### Option A: Separate Compose service, Nest standalone context, system `ffmpeg` / `ffprobe`

- A `video-worker` service runs `NestFactory.createApplicationContext` ([standalone applications](https://docs.nestjs.com/standalone-applications)): same codebase, config factories, and TypeORM, no HTTP port. Only that process registers the `@Processor`. The image is the API image plus the distro `ffmpeg` package, which provides `ffmpeg` and `ffprobe`. The worker downloads or reads the object from MinIO and runs `ffprobe` (`-print_format json -show_format -show_streams`, [ffprobe](https://ffmpeg.org/ffprobe.html)) and `ffmpeg` for a single frame. Duration is the format duration ffprobe prints. The thumbnail uses FFmpeg's `thumbnail` filter, whose purpose is to pick a representative frame rather than an arbitrary black one ([filters](https://ffmpeg.org/ffmpeg-filters.html)). Both are invoked through Node `child_process`. The queue carries the id and the key, not the file.
- **Pros:** Matches the diagram: FFmpeg is not in the API container, and a crash or a saturated CPU in the worker does not take down HTTP. DI, Joi config, and the database module stay the same code path as the API. No extra npm wrapper. Tests can run the worker against the real queue and real MinIO.
- **Cons:** A second image and a second long-running container. The worker image must be rebuilt when FFmpeg or the app changes. A 10 GB object has to be readable by the worker (temp file or an HTTP input URL); that disk and network cost sits on this service by design.

### Option B: Same separate container, through `fluent-ffmpeg`

- Same process model as A, with `fluent-ffmpeg@2.1.3` building the CLI arguments.
- **Pros:** A fluent API instead of argument arrays. It still shells out to a system `ffmpeg`, so the binary remains required.
- **Cons:** The package is looking for maintainers. 2.1.3 (2024-05-19) followed 2.1.2 (2017-04-23). The wrapper does not remove the operational dependency and it lags the ffmpeg CLI this image would install.

### Option C: Sandboxed processor forked from the API

- Nest's queues guide can run a BullMQ processor in a forked process. The fork is isolated from the API event loop. Dependency injection is not available inside the sandbox. FFmpeg would be installed in the API image, and Compose would not have the Video Worker container the diagram draws.
- **Pros:** No second deployment unit. A stuck FFmpeg does not stall BullMQ's lock renewal as easily as work on the API event loop.
- **Cons:** Breaks the container boundary already drawn (API vs Video Worker). The sandbox cannot use the Nest providers (config, repositories) without constructing them by hand. The API image grows an FFmpeg install it does not need to serve HTTP.

**Recommendation:** **Option A (dedicated Nest worker + system ffprobe/ffmpeg)** — the diagram already splits the worker out, and standalone application context is how Nest runs that process without a port. `fluent-ffmpeg` wraps the same binary and is not maintained as a current CLI binding. The sandbox keeps FFmpeg beside the API and drops DI. Persist at least `format.duration` from ffprobe; that is the field the plan names. The thumbnail is one frame chosen by the `thumbnail` filter, written under the video prefix (TD-04).

**Decision:** A (separate Nest worker, system ffprobe/ffmpeg, `thumbnail` filter)

---

## TD-06: Unique Public URL

**Context:** Each video needs a URL that is short and that never conflicts with another video (plan, Pontos de Atenção). Fase 04 edits the title, so the URL cannot be "whatever the title is today" unless the slug is frozen and still disambiguated. The Phase 02 plan and the TypeORM primary-key guidance use UUID primary keys for public entities. UUID v4 is 36 characters. Nano ID's default is 21 URL-safe characters (`A-Za-z0-9_-`) with a collision probability in the same range as UUID v4 (about 126 random bits vs 122). `nanoid@6.0.2` declares engines `^22 || ^24 || >=26`, which excludes the Node 25.6.0 image. `nanoid@5.1.16` declares `^18 || >=20`, includes Node 25, and is ESM (`"type": "module"`), which matches this project's `module: nodenext`.

**Options:**

### Option A: UUID primary key + separate unique public id (nanoid)

- The row id is a UUID, consistent with the Phase 02 plan. A second column, `public_id`, is `nanoid()` (default length 21), with a unique index. The URL path uses `public_id`. The object prefix uses the UUID (TD-04). On the rare unique-violation, generate another id and insert again. The index is what makes "nunca conflite" true; the collision odds are not the guarantee.
- **Pros:** Short URL, as the plan asks, without giving up the UUID primary key the rest of the model uses. The public id never depends on the title, so Fase 04 edits do not move the URL. Storage keys stay on the immutable primary key.
- **Cons:** Two identifiers per video. `nanoid@5` is ESM-only (fine under `nodenext`, awkward if a CommonJS script imports it). An extra unique index.

### Option B: UUID as the primary key and the URL

- `@PrimaryGeneratedColumn('uuid')` is the path segment. No new package. Uniqueness is the primary key.
- **Pros:** One identifier. Matches the TypeORM guidance and the Phase 02 id style exactly. No collision-retry logic.
- **Cons:** 36 characters with hyphens. The plan asks for a short URL. The value is still unguessable, so this is a length trade-off, not a uniqueness trade-off.

### Option C: Slug derived from the title

- The URL is a slug of the title, plus a numeric suffix when the slug is taken. A unique index on the slug rejects conflicts.
- **Pros:** Readable URLs. No id generator.
- **Cons:** Fase 04 changes the title. Updating the slug breaks existing links; freezing the slug leaves a URL that no longer matches the title. Two uploads of the same title need a suffix, so the "short and stable" property depends on a disambiguator anyway. Guessable slugs matter once Fase 04 adds unlisted videos.

**Recommendation:** **Option A (UUID primary key + nanoid public id)** — the plan's short URL and the project's UUID primary keys are both already specified, and they do not have to be the same column. Pin `nanoid@5.1.16`, default length 21, unique index, retry on conflict. Do not use `nanoid@6` on this image. Option B is the right fallback if a second column is rejected; the only thing lost is length.

**Decision:** A (UUID primary key + `nanoid@5.1.16` public id, length 21)

---

## TD-07: Streaming and Download

**Context:** The plan requires playback that starts before the whole file is downloaded, and a download of the video by the user. Fase 05 repeats the download as a button on the watch page; the backend capability is this phase. The diagram draws frontend → storage as "Streams", not frontend → API → storage. S3 `GetObject` with a `Range` header answers `206 Partial Content` and `Content-Range` ([GetObject](https://docs.aws.amazon.com/AmazonS3/latest/API/API_GetObject.html), sample for `Range: bytes=0-9`). Response-header overrides such as `response-content-disposition` are applied on **200 OK**, and the same page says those overrides are included when the status is 200. MinIO accepts `Range` on GET. Anonymous playback of a published video is Fase 05; this phase still has drafts, which must not be anonymously fetchable (TD-04).

**Options:**

### Option A: Presigned GET; the player sends Range to storage

- The API returns a time-limited presigned GET for the original object. The player requests byte ranges; MinIO/S3 returns 206. Download is a second presigned GET that sets `ResponseContentDisposition` to `attachment` for a full-object GET (200), so the override is actually applied. The playback URL does not set `attachment`.
- **Pros:** Matches the diagram (the browser streams from storage). The API never proxies a 10 GB body. Range support is S3's, including seek. Drafts stay private because the URL is signed and expires. One SDK (`s3-request-presigner`) covers upload and read.
- **Cons:** URLs expire; a long watch needs a fresh URL. Header overrides are specified for 200, so a download client that itself sends `Range` may not see `Content-Disposition: attachment`. Two URLs (play vs download), not one. Clock skew and path-style signing against MinIO have to be correct or every URL fails.

### Option B: The API proxies the object and implements 206

- The client sends `Range` to Nest. The API calls `GetObject` with that range and answers 206. Download is the same route with `Content-Disposition: attachment` on the full body.
- **Pros:** One origin, no presigned URL expiry, and the API can check the video status on every range. `Content-Disposition` is under our control for both 200 and 206.
- **Cons:** Every viewer pulls the file through the API process. That contradicts the diagram's frontend → storage stream and the requirement that large files not load the system. The worker and the API would both be on the byte path. Concurrent watchers multiply that cost.

### Option C: Public object URL

- The bucket or the object allows anonymous GET. The player uses Range directly. Download is a public URL with `Content-Disposition` stored on the object, or the same URL.
- **Pros:** No signing. Stable URLs. Range still works.
- **Cons:** A draft is fetchable by anyone who has, or can guess, the key. Fase 04's unlisted videos would be the same unless the object is made public only at publish time. `Content-Disposition: attachment` stored on the object would also affect playback. Anonymous access cannot be limited to "this user, for this hour".

**Recommendation:** **Option A (presigned GET, Range handled by storage)** — it is the diagram's stream path, and 206 is what S3 already returns for `Range`. Download is a second presigned full GET with `attachment`, not a proxy. Playback and download lifetimes are TD-10. Keep the bucket private (TD-04).

**Decision:** A (presigned GET; storage returns 206; separate download URL)

---

## TD-08: Video Status Lifecycle and Failure

**Context:** The plan creates the video as a draft when the upload starts, then processes it. The states requested for this phase are draft → processing → ready, or error. Fase 04 owns "rascunho → publicação", visibility (public / unlisted), and a channel panel that shows status. `ready` in this phase means "duration and thumbnail are stored", not "published". Publishing stays in Fase 04. Depends on TD-01 for how retries work and on TD-03 for when `processing` starts.

**Options:**

### Option A: One processing status: `draft | processing | ready | error`

- `draft` from the moment the row is created (upload started, parts in flight, or complete not yet enqueued). `processing` once the job has been enqueued. `ready` when ffprobe's duration and the thumbnail object are saved. `error` when the job ends in the failed set. Publication is a later column or flag (Fase 04), not a value of this status.
- **Pros:** Matches the phase wording and the pré-cadastro rule. A processed video can sit unpublished, which is what Fase 04's draft → publish flow needs. The panel in Fase 04 can show this status without redefining it.
- **Cons:** `processing` covers both "queued" and "the worker is inside FFmpeg". `draft` covers both "bytes still uploading" and "object complete, enqueue not committed". Those sub-states are not in the plan. Fase 04 must not reuse `draft` to mean "processed but unpublished".

### Option B: `ready` means published

- The same four words, and `ready` is only set when the video is public. Processing success is not its own state.
- **Pros:** One word for "a viewer may watch this".
- **Cons:** Collapses Fase 03 and Fase 04. There is no status for "thumbnail and duration are done, the owner has not published". The plan splits those phases on purpose.

### Option C: Add `uploading` between `draft` and `processing`

- `draft` is the empty row, `uploading` is parts in flight, then `processing`, `ready`, and `error`.
- **Pros:** The channel panel can tell "no bytes yet" from "upload in progress" without reading the multipart upload id.
- **Cons:** The plan names one pre-processing state, rascunho. An extra value is a status the phase text does not ask for, and the client already knows it is uploading.

**Recommendation:** **Option A** — `draft` until the job is accepted, `processing` until the worker finishes, `ready` when duration and thumbnail are stored, `error` on permanent failure. `ready` means processed, not published (TD-12). Reprocess of `error` is out of scope (TD-11).

Failure behavior, on top of that status:

- Transient failures (worker killed, MinIO timeout, FFmpeg crash) retry with BullMQ `attempts: 3` and exponential `backoff` (`delay: 1000`), the values in the BullMQ retry example. Status stays `processing` until the last attempt fails.
- A file ffprobe cannot read is permanent: throw `UnrecoverableError` so the remaining attempts are skipped ([Stop retrying jobs](https://docs.bullmq.io/patterns/stop-retrying-jobs)), set `error`, and keep the object.
- Do not delete the original on failure. The plan does not ask for that, and deleting it forces another 10 GB upload. Disk stays occupied until a later cleanup.
- An upload that never completes stays `draft` and is not enqueued. Abort the incomplete multipart upload so parts do not remain (TD-02).

**Decision:** A (`draft` → `processing` → `ready` | `error`). `ready` means processed, not published (TD-12). Three attempts, exponential backoff delay 1000 ms. No reprocess in this phase (TD-11).

---

## TD-09: ffprobe Fields to Persist

**Context:** Fase 03 requires duration and one thumbnail. ffprobe also returns the video stream's width, height, and codec. Approved on 2026-12-16.

**Decision:** Store `duration` in its own column. Store `width`, `height`, and `codec` in a PostgreSQL `jsonb` column named `metadata`. Do not add separate columns for those three fields.

---

## TD-10: Presigned URL Lifetimes

**Context:** Presigned GET URLs expire. The SDK allows up to 7 days. Playback and download need different lifetimes because a leaked download URL should die sooner. Approved on 2026-12-16.

**Decision:** Playback URLs last **1 hour** (3600 seconds). Download URLs last **15 minutes** (900 seconds). Pass `expiresIn` on `getSignedUrl` for both. These values do not apply to upload part URLs.

---

## TD-11: Reprocess After Error

**Context:** A video can end in `error` after ffprobe or FFmpeg fails permanently. Fase 04 shows status on the channel panel. Approved on 2026-12-16.

**Decision:** Phase 03 has no endpoint and no worker path that enqueues a video already in `error`. The original object and the `error` status stay. Reprocess is out of scope.

---

## TD-12: Meaning of `ready`

**Context:** Fase 03 ends processing at `ready`. Fase 04 owns rascunho → publicação and public/unlisted visibility. Approved on 2026-12-16.

**Decision:** `ready` means duration and thumbnail are stored. It does not mean the video is published or anonymously watchable. Publishing belongs to Phase 04.

---

## Decisions Summary

| ID | Decision | Recommendation | Choice |
|----|----------|----------------|--------|
| TD-01 | Queue technology | BullMQ 6 on Redis (`@nestjs/bullmq@11.0.5`) | A (BullMQ on Redis) |
| TD-02 | Direct-to-storage upload | Presigned S3 multipart upload | A (presigned multipart) |
| TD-03 | Completion trigger | Client complete call, then enqueue | A (client complete call) |
| TD-04 | Bucket and keys | One private bucket, `videos/{id}/…` | A (one private bucket) |
| TD-05 | Worker and FFmpeg | Separate Nest worker, system ffprobe/ffmpeg | A (separate Nest worker) |
| TD-06 | Unique public URL | UUID primary key + nanoid 5.1.16 public id | A (UUID + nanoid public id) |
| TD-07 | Streaming and download | Presigned GET; storage returns 206; second URL to download | A (presigned GET + download URL) |
| TD-08 | Status and failure | `draft → processing → ready \| error`; keep the file | A (that lifecycle, 3 attempts) |
| TD-09 | ffprobe fields | duration column + jsonb metadata | duration + `{ width, height, codec }` |
| TD-10 | Presigned lifetimes | — | 1 hour playback, 15 minutes download |
| TD-11 | Reprocess after error | — | Out of scope for Phase 03 |
| TD-12 | Meaning of `ready` | processed, not published | `ready` is processed; publish is Phase 04 |

---

## Pinned Versions (recommended path)

Checked on 2026-12-15 against the installed NestJS 11.1.16 and Node 25.6.0. These are the versions to plan against, not an install step in this document.

| Package or image | Version | Why this one |
|------------------|---------|--------------|
| `@nestjs/bullmq` | 11.0.5 | Peers Nest `^10 \|\| ^11` only. 12.0.x is the Nest 12 line (pure ESM, peers include Nest 12). |
| `bullmq` | 6.7.14 | Current 6.x inside the 11.0.5 peer range (`^3 \|\| ^4 \|\| ^5 \|\| ^6`). Node `>=14.18`. Redis backend, not the Postgres backend. |
| `ioredis` | 5.11.1 | BullMQ 6 peer `ioredis >= 5`. Nest's queues guide installs it explicitly. |
| Redis | 7 (Compose) | Broker for BullMQ. New service; Phase 02's in-memory throttler stays as decided. |
| `@aws-sdk/client-s3` | 3.1190.0 | Multipart control plane and `GetObject`. Node `>=20`. |
| `@aws-sdk/s3-request-presigner` | 3.1190.0 | Same release as the client. Presigned `UploadPart` and `GetObject`. |
| MinIO | `quay.io/minio/minio`, standalone | Official image. S3 API on 9000, console on 9001. Path-style access. |
| `nanoid` | 5.1.16 | Node `^18 \|\| >=20` includes 25.6.0. 6.0.2's engines (`^22 \|\| ^24 \|\| >=26`) do not. |
| FFmpeg | distro `ffmpeg` in the worker image | Provides `ffmpeg` and `ffprobe`. No npm wrapper. |

---

## Resolved Questions

The four open points from 2026-12-15 are TD-09, TD-10, TD-11, and TD-12. Nothing in that list is still open.

---

## References

- [docs/project-plan.md](../project-plan.md) — Fase 03, Fase 04 (draft → publish), Pontos de Atenção
- [docs/diagrams/software-arch.mermaid](../diagrams/software-arch.mermaid) — queue TBD, S3/MinIO, Video Worker, frontend streams from storage
- [docs/decisions/technical-decisions-phase-01-config.md](technical-decisions-phase-01-config.md), [docs/decisions/technical-decisions-phase-02-auth.md](technical-decisions-phase-02-auth.md)
- [NestJS queues](https://docs.nestjs.com/application/queues) — `@nestjs/bullmq`, attempts, backoff, separate nodes, sandboxed processors
- [NestJS standalone applications](https://docs.nestjs.com/standalone-applications) — `createApplicationContext`
- [NestJS RabbitMQ](https://docs.nestjs.com/microservices/rabbitmq) — `Transport.RMQ`, `noAck`, `nackOnInternalError`
- [BullMQ stop retrying jobs](https://docs.bullmq.io/patterns/stop-retrying-jobs) — `UnrecoverableError`
- [BullMQ PostgreSQL backend](https://docs.bullmq.io/guide/postgresql) — optional, not the recommendation
- [pg-boss](https://github.com/timgit/pg-boss) — `pg-boss@12.42.1`
- [S3 uploading objects](https://docs.aws.amazon.com/AmazonS3/latest/userguide/upload-objects.html) — 5 GB single PUT
- [S3 multipart limits](https://docs.aws.amazon.com/AmazonS3/latest/userguide/qfacts.html)
- [S3 multipart overview](https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html)
- [S3 presigned URLs](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html)
- [S3 GetObject](https://docs.aws.amazon.com/AmazonS3/latest/API/API_GetObject.html) — `Range`, 206, response overrides on 200
- [MinIO Docker quickstart](https://github.com/minio/minio/blob/master/docs/docker/README.md) — `quay.io/minio/minio`, ports 9000 and 9001
- [MinIO bucket notifications](https://github.com/minio/minio/blob/master/docs/bucket/notifications/README.md) — `s3:ObjectCreated:CompleteMultipartUpload`
- [MinIO objects and versioning](https://docs.min.io/aistor/administration/objects-and-versioning/) — path-style is the default bucket access
- [minio#11167](https://github.com/minio/minio/issues/11167) — presigned URL per multipart operation
- [ffprobe](https://ffmpeg.org/ffprobe.html) — `-print_format json`, `-show_format`, `-show_streams`
- [FFmpeg filters](https://ffmpeg.org/ffmpeg-filters.html) — `thumbnail`
- [nanoid](https://github.com/ai/nanoid) — default 21 characters, collision comparison with UUID v4
- npm registry, 2026-12-15 — versions and `engines` for `@nestjs/bullmq@11.0.5`, `bullmq@6.7.14`, `ioredis@5.11.1`, `pg-boss@12.42.1`, `@nestjs/microservices@11.1.16`, `amqplib@2.4.4`, `amqp-connection-manager@5.0.1`, `@aws-sdk/client-s3@3.1190.0`, `@aws-sdk/s3-request-presigner@3.1190.0`, `@aws-sdk/client-sqs@3.1190.0`, `nanoid@5.1.16`, `nanoid@6.0.2`, `fluent-ffmpeg@2.1.3`, `@tus/server@2.4.7`
