# Phase 03 — Validation

**Status:** clean

Checked against `docs/project-plan.md` (Fase 03 and Fase 04), the approved decisions, Phase 01 and Phase 02 plans, the testing guide, and the NestJS 11 / TypeORM 0.3.28 / BullMQ / AWS SDK facts in `library-refs.md`.

No open inconsistencies, ambiguities, missing decisions, dependency gaps, or unmapped consequences remain. The items below were found on the first pass and closed before the plan was written.

## Closed on the first pass

| Issue | Type | Resolution |
|-------|------|------------|
| Testing guide still says local filesystem for object storage. Presigned multipart cannot be tested that way. | Inconsistency | TD-02 wins. Dev and tests use MinIO. The guide file is not edited in this phase. |
| "10 GB" has no integer bound. | Ambiguity | The plan caps `byteSize` at 10 × 2^30 bytes (10737418240). |
| TD-10 sets playback and download lifetimes only. Part URLs were unset, and a 10 GiB upload can outlast one hour. | Missing parameter | Upload part URLs last 6 hours (21600 seconds). Recorded in SI-03.1 and SI-03.5. It does not change TD-10. |
| `ready` is not published (TD-12), but the phase still requires streaming. | Ambiguity | Playback and download require the authenticated owner and status `ready`. Anonymous access waits for Phase 05. A non-owner receives the same 404 as a missing video. |
| The client must see when processing finishes. The channel panel is Phase 04. | Unmapped consequence | `GET /videos/:publicId` for the owner returns status, duration, metadata, and a thumbnail URL when `ready`. |
| TD-02 says to abort a cancelled or abandoned multipart upload. | Unmapped consequence | `DELETE /videos/:publicId` while `draft` aborts the multipart upload and deletes the row. Other statuses return 409. No sweeper in this phase. |
| A file with duration but no video stream cannot yield a frame. | Unmapped consequence | The worker treats that as unreadable: `UnrecoverableError`, status `error`, object kept. |
| Content types are not listed in the plan. | Ambiguity | `contentType` must match `video/*` at upload start (`VALIDATION_ERROR` otherwise). ffprobe is still the authority: an unreadable file ends in `error`. |
| Presigned host inside Compose is `minio`, which a browser on the host cannot use. | Unmapped consequence | `S3_ENDPOINT` is for server-side calls. `S3_PUBLIC_ENDPOINT` is the host embedded in presigned URLs. Compose defaults both to `http://minio:9000` so in-container tests can fetch them. |
| FFmpeg is only on the worker image, while `npm test` runs in `nestjs-api`. | Dependency gap | Processor branch logic is unit-tested with an injected runner. The real ffprobe/ffmpeg spec runs in `video-worker` with `REQUIRE_FFMPEG=1` and skips in the API image when that variable is unset. |
| BullMQ does not add a job when `jobId` already exists. | Unmapped consequence | Matches TD-11 and the idempotent complete call. A second complete while `processing` returns the current video and does not enqueue again. |
| CompleteMultipartUpload and `queue.add` are two writes. | Unmapped consequence | Status stays `draft` until `queue.add` succeeds. The client may retry complete. `jobId` is the video id. |
| Phase 02 is specified but not in the tree. | Dependency | `project-plan.md` says Fase 03 depends on Fase 02. The plan assumes the Phase 02 guard, user, channel, validation pipe, and error filter exist. |
| Context7 TypeORM 0.3.28 snippets show `simple-json`, not a `jsonb` example. | Consistency with TD-09 | PostgreSQL 17 has `jsonb`. The plan uses `@Column({ type: "jsonb" })`, the same `type` option the 0.3.28 docs show. `simple-json` is the fallback for databases without a JSON type and is not used. |
| Context7 did not return `forcePathStyle`. | Consistency with TD-02 | MinIO's default is path-style. The plan still sets `forcePathStyle: true` and `endpoint` on `S3Client`. No package pin changed. |
| The challenge requires a persisted `title`. The first plan draft had none. | Missing field | `title` varchar(255) not null. `POST /videos` accepts an optional `title` (1–255). When omitted, the title is `fileName` without its extension. Responses for create, complete, and get include `title`. |
| Definition of Done includes lint. The deliverables checklist omitted it. | Missing check | Deliverables include `npm run lint`. |

## Re-check

- Fase 03 capabilities each map to at least one SI.
- No decision contradicts Phase 01, Phase 02, or another TD.
- `ready` is not used as "published".
- Error shape is inherited from Phase 02. New codes are only in the Phase 03 catalog.
- Queue payload is the video id, not the file.
- Failure of an unreadable file does not retry. Transient failure retries three times. `error` is not re-queued.
