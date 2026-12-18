# phase-03-videos — Progress

**Status:** completed
**SIs:** 11/11 completed

### SI-03.1 — Dependencies, Configuration, and Compose Services
- **Status:** completed
- **Tests:** no tests
- **Observations:** Compose adds `redis`, `minio`, and `video-worker`. Package pins match the approved decisions.

### SI-03.2 — Video Entity and VideosModule
- **Status:** completed
- **Tests:** video.entity.integration-spec.ts and videos.module.spec.ts passed inside `npm test -- --runInBand`
- **Observations:** `title` is varchar(255) not null. Channel owns the inverse `videos` relation, so existing datasources also register `Video`.

### SI-03.3 — Storage Service
- **Status:** completed
- **Tests:** storage.module.spec.ts and storage.service.integration-spec.ts passed (real MinIO: multipart, 206, attachment)
- **Observations:** `PutBucketCors` is attempted on startup. This MinIO build returns NotImplemented for that call; the error is ignored and the bucket still works.

### SI-03.4 — Video Processing Queue
- **Status:** completed
- **Tests:** queue.module.spec.ts and video-processing.queue.integration-spec.ts passed against Redis
- **Observations:** none

### SI-03.5 — Start Multipart Upload
- **Status:** completed
- **Tests:** videos.service.spec.ts, videos.service.integration-spec.ts, test/videos.e2e-spec.ts
- **Observations:** omitted `title` becomes `fileName` without the extension.

### SI-03.6 — Complete Upload and Enqueue
- **Status:** completed
- **Tests:** covered by the service and e2e files above (200, one job, second complete stays one job)
- **Observations:** none

### SI-03.7 — Delete a Draft Upload
- **Status:** completed
- **Tests:** service integration and e2e (204 then 404; non-draft 409)
- **Observations:** none

### SI-03.8 — Read Video Status
- **Status:** completed
- **Tests:** service unit and e2e owner/non-owner cases
- **Observations:** none

### SI-03.9 — Playback and Download URLs
- **Status:** completed
- **Tests:** service integration fetched a real 206 and a 200 with `attachment`; e2e checks TTLs 3600 and 900
- **Observations:** none

### SI-03.10 — Worker Process Bootstrap
- **Status:** completed
- **Tests:** worker.module.spec.ts passed
- **Observations:** `Dockerfile.worker` installs ffmpeg. `Dockerfile.dev` does not.

### SI-03.11 — Probe, Thumbnail, and Terminal Status
- **Status:** completed
- **Tests:** video.processor.spec.ts passed in `npm test`. video.processor.integration-spec.ts passed with `REQUIRE_FFMPEG=1` (2 tests: real sample ready, non-video error)
- **Observations:** the integration file is skipped unless `REQUIRE_FFMPEG=1`.

Full suite after implementation: `npm test -- --runInBand --forceExit` — 33 passed, 1 skipped, 171 passed, 2 skipped, 173 total. `npm run test:e2e -- --runInBand --forceExit` — 4 suites, 57 tests passed.
