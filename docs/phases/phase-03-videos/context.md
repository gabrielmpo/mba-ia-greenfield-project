# Phase 03 — Context

Sources read before planning. Decisions in the current-phase document are approved and are hard constraints.

## Project plan

`docs/project-plan.md`, Fase 03 — Upload e Processamento de Vídeos. Depends on Fase 01 and Fase 02. Backend scope for this plan is `nestjs-project/` only.

Capabilities:

- Object storage for videos and thumbnails
- Background processing queue
- Upload up to 10 GB without holding the file in the API, with resume after a dropped connection
- Create the video as a draft when the upload starts
- After upload, extract duration and metadata and generate one thumbnail frame
- A short unique URL per video
- Playback that starts before the whole file is downloaded
- Download of the video

Fase 04 owns editing, public/unlisted visibility, and rascunho → publicação. Fase 05 owns anonymous watching and the download button in the UI. This phase provides the download URL on the API.

## Decisions

`docs/decisions/technical-decisions-phase-03-videos.md` (Decided, approved 2026-12-16).

| ID | Choice |
|----|--------|
| TD-01 | BullMQ on Redis. `@nestjs/bullmq@11.0.5`, `bullmq@6.7.14`, `ioredis@5.11.1`, Redis 7. Job id = video id |
| TD-02 | Presigned S3 multipart. `@aws-sdk/client-s3@3.1190.0`, `@aws-sdk/s3-request-presigner@3.1190.0`, MinIO path-style |
| TD-03 | Client sends part ETags; API calls `CompleteMultipartUpload`, then enqueues |
| TD-04 | One private bucket. Keys `videos/{uuid}/original` and `videos/{uuid}/thumbnail.jpg` |
| TD-05 | Separate Compose service. Nest `createApplicationContext`. System `ffprobe` / `ffmpeg`. Thumbnail filter |
| TD-06 | UUID primary key. `public_id` from `nanoid@5.1.16`, length 21, unique |
| TD-07 | Presigned GET. Player `Range` is answered 206 by storage. Download is a second presigned GET |
| TD-08 | `draft` → `processing` → `ready` \| `error`. Three attempts, exponential backoff delay 1000 ms. Keep the object |
| TD-09 | `duration_seconds` column. `metadata` jsonb holds `width`, `height`, `codec` |
| TD-10 | Playback URL 3600 s. Download URL 900 s |
| TD-11 | No reprocess of `error` in this phase |
| TD-12 | `ready` means processed, not published |

Previous phases, Decisions Summary only, then the full Phase 02 document where the auth contract was needed:

- Phase 01: `@nestjs/config`, Joi, `registerAs` namespaces
- Phase 02: custom `JwtAuthGuard` as a global `APP_GUARD`, `@Public()` opt-out, `@CurrentUser()` with JWT `sub` = user id, `{ statusCode, error, message }` domain errors, `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`), one channel per user

Phase 02 code is not in this tree yet (`package.json` is still the Phase 01 set). The plan treats Phase 02 as already implemented, which is the planning rule for a later phase.

## Code and runtime

- NestJS `@nestjs/common` / `@nestjs/core` 11.1.16, Express adapter, TypeORM 0.3.28, `pg` 8.20.0
- PostgreSQL 17 service `db` in `nestjs-project/compose.yaml`
- Node 25.6.0 (`Dockerfile.dev`). That image installs `procps` and `curl` only
- `module: nodenext` in `tsconfig.json`

## Testing guide

`.claude/skills/testing-guide-nestjs-project/SKILL.md` plus `references/file-conventions.md` and `references/external-systems.md`.

- Entities: integration tests on real PostgreSQL
- Services with branching and database access: unit tests with mocked repositories, plus integration tests on the real database
- Services that touch storage or the queue: exercise the real MinIO and Redis services (the guide's filesystem storage note predates TD-02)
- Modules with configured imports: compilation tests
- Controllers: E2E only, one `test/videos.e2e-spec.ts`
- DTOs: one validation-wiring case per endpoint inside that E2E file
- No controller unit tests

## Library notes

`library-refs.md` in this directory. Context7 did not change the approved package pins.
