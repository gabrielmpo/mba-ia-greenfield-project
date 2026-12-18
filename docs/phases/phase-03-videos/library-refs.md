# Library references — Phase 03

Context7 MCP is not installed in this environment. Docs were read from the public Context7 HTTP API on 2026-12-16:

- Search: `GET https://context7.com/api/v1/search?query=<lib>`
- Docs: `GET https://context7.com/api/v1/<library-id>?type=txt&topic=<topic>&tokens=5000`

`/api/v2/search` answers the same search payload. Pins were not changed after these reads.

## NestJS 11

| | |
|---|---|
| Library id | `/nestjs/docs.nestjs.com` |
| Versions queried | default index, and `__branch__11.0.0` |
| Topics | `queues bullmq WorkerHost`; `standalone application createApplicationContext`; `queues BullMQ attempts backoff separate processes` (on the 11.0.0 branch) |

Facts used:

- `BullModule.forRoot({ connection: { host, port } })` and `BullModule.forRootAsync({ useFactory })` register the Redis connection. `BullModule.registerQueue({ name })` registers a queue.
- Producers inject the queue with `@InjectQueue(name)` and call `queue.add(jobName, data)`. Job data must be serializable.
- Consumers are `@Processor(name)` classes that extend `WorkerHost` and implement `process(job)`.
- A process can register the queue and omit the processor provider, so only another process runs jobs (background-jobs guide: leave the processor out when the worker flag is off).
- Sandboxed `processors: [file]` run without Nest DI. The plan does not use that mode (TD-05).
- `NestFactory.createApplicationContext(AppModule)` starts the container with no HTTP listener. `app.get` resolves providers. `app.close()` shuts it down.

The 11.0.0 queues chapter matches the `forRoot` / `WorkerHost` / separate-process behavior above. `@nestjs/bullmq@11.0.5` stays the pin: its peer range is Nest `^10 || ^11`, and the installed packages are 11.1.16.

## `@nestjs/bullmq` and BullMQ

| | |
|---|---|
| Library ids | `/websites/bullmq_io` (docs), `/taskforcesh/bullmq` (package index) |
| Topics | `UnrecoverableError attempts backoff jobId deduplication`; `NestJS WorkerHost Processor BullModule` |
| Package versions in the BullMQ index | includes `v6.5.3` and `v5.81.5`, not the registry's `6.7.14`. The docs site is what the plan follows for behavior. `6.7.14` remains the pin. |

Facts used:

- `import { Processor, WorkerHost, OnWorkerEvent } from '@nestjs/bullmq'`. `@OnWorkerEvent('completed')` and the same decorator for `'failed'` run on the worker.
- `queue.add(name, data, { attempts: 3, backoff: { type: 'exponential', delay: 1000 } })`. Without `attempts`, a failure is not retried.
- `import { UnrecoverableError } from 'bullmq'`. Throwing it moves the job to the failed set and skips remaining attempts.
- `jobId` overrides the generated id. Adding a job whose id already exists does not add a second job. The plan sets `jobId` to the video id.
- `BullModule` in these snippets is the Nest package (`@nestjs/bullmq`), not `@taskforcesh/nestjs-bullmq-pro`.

## TypeORM 0.3.28 and `@nestjs/typeorm` 11

| | |
|---|---|
| Library ids | `/typeorm/typeorm/0.3.28`, `/nestjs/typeorm/11.0.0` |
| Topics | `jsonb column PrimaryGeneratedColumn uuid`; `jsonb json column type postgres`; `TypeOrmModule forFeature forRootAsync` |

Facts used:

- `@PrimaryGeneratedColumn("uuid")` generates a UUID primary key. The video id uses it.
- `@Column({ type: "..." })` sets the column type. The 0.3.28 snippets that came back for "json" describe `simple-json` (a string column for databases without a JSON type). They do not show a `jsonb` example.
- TD-09 still uses PostgreSQL `jsonb`. The plan writes `@Column({ type: "jsonb" })` through the documented `type` option. `simple-json` is not used.
- `@nestjs/typeorm` 11 is installed with `TypeOrmModule`. The app already uses `forRootAsync`. Feature modules use `TypeOrmModule.forFeature([Entity])`.

## AWS SDK for JavaScript v3 (S3 and presigner)

| | |
|---|---|
| Library ids | `/websites/aws_amazon_awsjavascriptsdk_v3`, `/websites/aws_amazon_sdk-for-javascript_v3_developer-guide` |
| Topics | `S3 presigned URL getSignedUrl UploadPart CreateMultipartUpload forcePathStyle`; `presigned URL multipart upload S3 client forcePathStyle`; `forcePathStyle` |

Facts used:

- `import { S3Client, CreateMultipartUploadCommand, UploadPartCommand, CompleteMultipartUploadCommand, PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3"`.
- `CreateMultipartUploadCommand` input requires `Bucket` and `Key`. The output includes `UploadId`.
- `UploadPartCommand` is the part upload. The presigned URL for that command is what the browser PUTs.
- `CompleteMultipartUploadCommand` finishes the upload.
- `import { getSignedUrl } from "@aws-sdk/s3-request-presigner"`. `getSignedUrl(client, command, { expiresIn })` returns the URL. The developer-guide example uses `expiresIn: 3600`. The plan passes `expiresIn` explicitly (TD-10 and the 6-hour part TTL).
- `new S3Client({ region })` is the documented constructor. A query for `forcePathStyle` did not return that property. MinIO path-style remains a MinIO requirement (TD-02). The plan still sets `endpoint` and `forcePathStyle: true` on the client used against MinIO.

Package pins stay `@aws-sdk/client-s3@3.1190.0` and `@aws-sdk/s3-request-presigner@3.1190.0`.

## nanoid 5.1.16

| | |
|---|---|
| Library id | `/ai/nanoid/5.1.16` |
| Topic | `nanoid default size customAlphabet collision ESM` |

Facts used:

- `import { nanoid } from 'nanoid'`. `nanoid()` returns 21 URL-safe characters. `nanoid(10)` shortens the id and raises the collision chance. The plan keeps the default length and a unique index.
- Nano ID 5 is installed for ESM (`import`). That matches `module: nodenext`.
- `nanoid@6.0.2` is a different major. It stays rejected because its npm `engines` field excludes Node 25. Context7's 5.1.16 page does not contradict that.

## FFmpeg / ffprobe

| | |
|---|---|
| Library id | `/websites/ffmpeg_documentation` |
| Topics | `ffprobe json show_format duration thumbnail filter`; `ffprobe -show_format -print_format json duration streams` |

Facts used:

- The `thumbnail` filter selects one representative frame per batch (`thumbnail=50` in the docs). The worker uses that filter and writes a single image.
- The second topic did not return the `-show_format` / `-print_format json` flags; the index leaned toward other filters that mention duration. The worker still calls `ffprobe` with `-print_format json -show_format -show_streams`, which is the ffprobe manual's JSON writer and format/stream sections (already cited in the decisions). Duration is read from the format section. Width, height, and codec are read from the first video stream (TD-09).

No npm package is added for FFmpeg. The worker image installs the distro `ffmpeg` package, which provides `ffmpeg` and `ffprobe`.
