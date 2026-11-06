# Jobs standards

Last checked: 2026-11-05

Scope: background queues, workers and job schedulers in `packages/senly/src/queue/**`, the Redis connection they use (`packages/senly/src/redis/queue-connection.ts`), and the circuit breakers that wrap provider and webhook calls (`packages/senly/src/circuit-breaker/**`).

## Sources

| Source                                                                                                                                                                                                                               | Version/edition            | URL                                                              | How currency was confirmed                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| BullMQ guide and patterns (job ids, deduplication, auto-removal, retries, stalled jobs, workers, events, job schedulers, graceful shutdown, going to production, connections, metrics, idempotent jobs, stop retrying, failing fast) | 6.x docs; installed 6.3.16 | https://docs.bullmq.io/guide/introduction                        | docs.bullmq.io serves the current 6.x line only (API reference labelled v6.6.1 on 2026-11-05). No per-patch docs exist for 6.3.16, so every option used below was checked against the 6.3.16 type definitions in `node_modules/.bun/bullmq@6.3.16*/dist/esm`. |
| BullMQ API reference: `WorkerOptions`, `Job`, `Queue`, `Worker`                                                                                                                                                                      | v6 (labelled v6.6.1)       | https://docs.bullmq.io/api/interfaces/v6.WorkerOptions.html      | Defaults for `lockDuration`, `stalledInterval`, `maxStalledCount` match the 6.3.16 `worker-options.d.ts`.                                                                                                                                                     |
| BullMQ home page ("At-least-once delivery")                                                                                                                                                                                          | live page                  | https://docs.bullmq.io/                                          | Fetched 2026-11-05.                                                                                                                                                                                                                                           |
| BullMQ changelog                                                                                                                                                                                                                     | 6.0.0 to 6.6.1             | https://docs.bullmq.io/changelog                                 | Read 6.0.0 (breaking changes) through 6.6.1. npm registry `latest` is 6.7.0 (https://registry.npmjs.org/bullmq/latest). No newer major.                                                                                                                       |
| ioredis README                                                                                                                                                                                                                       | 6.0.0 tag                  | https://github.com/redis/ioredis/blob/v6.0.0/README.md           | npm `latest` is 6.0.0; `beta` is 6.1.0-beta.1. Repository field on npm points to github.com/redis/ioredis.                                                                                                                                                    |
| ioredis changelog                                                                                                                                                                                                                    | 6.0.0 (2026-07-31)         | https://github.com/redis/ioredis/blob/main/CHANGELOG.md          | 6.0.0 breaking changes read: Node.js 20+, RESP3 by default. No newer stable major.                                                                                                                                                                            |
| opossum README                                                                                                                                                                                                                       | 10.0.0 tag                 | https://github.com/nodeshift/opossum/blob/v10.0.0/README.md      | npm `latest` is 10.0.0 (2026-06-24). No newer major.                                                                                                                                                                                                          |
| opossum `lib/circuit.js` (option docs and `fire()` source)                                                                                                                                                                           | 10.0.0 tag                 | https://github.com/nodeshift/opossum/blob/v10.0.0/lib/circuit.js | Same tag as installed (`node_modules/.bun/opossum@10.0.0`).                                                                                                                                                                                                   |
| opossum changelog                                                                                                                                                                                                                    | 10.0.0                     | https://github.com/nodeshift/opossum/blob/v10.0.0/CHANGELOG.md   | 10.0.0 breaking change: Node.js 20 support removed.                                                                                                                                                                                                           |

## Checklist

### Custom job ids and dedupe

- A job that must run once per business key sets `jobId` built from that key. — https://docs.bullmq.io/guide/jobs/job-ids (BullMQ 6.x)
- Custom job ids never contain `:`; use `-` or `_`. — https://docs.bullmq.io/guide/jobs/job-ids (BullMQ 6.x)
- Custom job ids are never digits only (`"123"` throws `Custom Id cannot be integers`); add a prefix such as `pay-init-`. — https://docs.bullmq.io/guide/jobs/job-ids (BullMQ 6.x)
- `Queue.add` with a `jobId` that is still stored in the queue is ignored and emits `duplicated`; this includes completed and failed jobs kept by `removeOnComplete`/`removeOnFail`. A resolved `add` is not proof that a new job was created. — https://docs.bullmq.io/guide/queues/auto-removal-of-jobs#what-about-idempotence (BullMQ 6.x)
- A job removed by `removeOnComplete`, `removeOnFail` or `job.remove()` no longer blocks its id; the same id can be added and run again. Job-id dedupe lasts only as long as retention. — https://docs.bullmq.io/guide/jobs/job-ids (BullMQ 6.x)
- Duplicate protection for money movement lives in Postgres (unique key or status-guarded update), never only in the BullMQ job id. — https://docs.bullmq.io/guide/jobs/job-ids (BullMQ 6.x)
- To rerun a job whose id is still retained as failed, call `job.retry('failed')` or remove the job first; re-adding the same id does nothing. `retry` throws if the job is missing, locked or not finished. — https://docs.bullmq.io/api/classes/v6.Job.html#retry (BullMQ v6)
- Jobs made by a Job Scheduler get a special id and cannot take a custom `jobId`; tell them apart by job name. — https://docs.bullmq.io/guide/job-schedulers (BullMQ 6.x)

### Deduplication option

- `deduplication: { id }` (simple mode) ignores new jobs with the same id until the first job completes or fails; after that a new job is accepted, even while the first is still retained. — https://docs.bullmq.io/guide/jobs/deduplication (BullMQ 6.x)
- `deduplication: { id, ttl }` (throttle mode) ignores same-id jobs for `ttl` milliseconds only. — https://docs.bullmq.io/guide/jobs/deduplication (BullMQ 6.x)
- Debounce mode is `delay` plus `deduplication: { id, ttl, extend: true, replace: true }`; the newest job data wins. — https://docs.bullmq.io/guide/jobs/deduplication (BullMQ 6.x)
- `keepLastIfActive: true` ignores `ttl`, allows at most 1 active and 1 waiting job per dedup id, and keeps only the latest data; it is present in the 6.3.16 `DeduplicationOptions` type. — https://docs.bullmq.io/guide/jobs/deduplication#keep-last-if-active-mode (BullMQ 6.x)
- `job.remove()` or `queue.removeDeduplicationKey(id)` ends deduplication early. — https://docs.bullmq.io/guide/jobs/deduplication (BullMQ 6.x)
- Do not use `deduplication.reschedule`: the current docs describe it, but the installed 6.3.16 `DeduplicationOptions` type has only `id`, `ttl`, `extend`, `replace` and `keepLastIfActive`. — https://docs.bullmq.io/guide/jobs/deduplication#rescheduling-a-delayed-job (BullMQ 6.x docs; 6.3.16 typings)
- An ignored or replaced add emits `deduplicated` on `QueueEvents` with `jobId`, `deduplicationId` and `deduplicatedJobId`; log it wherever a dropped job loses work. — https://docs.bullmq.io/guide/jobs/deduplication#the-deduplicated-event (BullMQ 6.x)

### `removeOnComplete` and `removeOnFail`

- `removeOnComplete` and `removeOnFail` take `true`, a count, or `{ age, count }`; `age` is in seconds. — https://docs.bullmq.io/guide/queues/auto-removal-of-jobs (BullMQ 6.x)
- Removal is lazy: an aged job is removed only when another job completes (or fails) after it expires. Tests must not expect a job to vanish at exactly `age`. — https://docs.bullmq.io/api/interfaces/v6.WorkerOptions.html#removeoncomplete (BullMQ v6)
- Without these options, finished jobs are kept forever. — https://docs.bullmq.io/guide/going-to-production#auto-job-removal (BullMQ 6.x)
- Keep failed jobs longer and in larger numbers than completed jobs. — https://docs.bullmq.io/guide/queues/auto-removal-of-jobs#keep-a-certain-number-of-jobs (BullMQ 6.x)
- `true` removes every finished job of that kind regardless of name. — https://docs.bullmq.io/guide/queues/auto-removal-of-jobs#remove-all-finalized-jobs (BullMQ 6.x)
- Job data is stored in Redis as clear text; keep phone numbers, email addresses and raw provider payloads out of `job.data`, or encrypt them before `add`. — https://docs.bullmq.io/guide/going-to-production#protecting-data (BullMQ 6.x)

### Attempts and backoff

- Retries happen only when `attempts` is greater than 1; without `backoff`, a failed job is retried at once. — https://docs.bullmq.io/guide/retrying-failing-jobs (BullMQ 6.x)
- `fixed` waits `delay` ms; `exponential` waits `2^(attemptsMade - 1) * delay` ms. — https://docs.bullmq.io/guide/retrying-failing-jobs#built-in-backoff-strategies (BullMQ 6.x)
- `jitter` is between 0 and 1; with `jitter: 0.5` the wait falls between 50 % and 100 % of the computed delay. — https://docs.bullmq.io/guide/retrying-failing-jobs#fixed (BullMQ 6.x)
- A custom backoff needs `backoff: { type: 'custom' }` on the job and `settings.backoffStrategy` on the Worker; returning `0` requeues at once and `-1` fails the job without retry. — https://docs.bullmq.io/guide/retrying-failing-jobs#custom-back-off-strategies (BullMQ 6.x)
- Processors throw `Error` instances only. — https://docs.bullmq.io/guide/retrying-failing-jobs (BullMQ 6.x)
- A failure that must not be retried (bad input, final provider answer) throws `UnrecoverableError`; it overrides `attempts`. `Job#discard()` was removed in 6.0.0. — https://docs.bullmq.io/patterns/stop-retrying-jobs (BullMQ 6.x)
- `job.attemptsMade` counts failed attempts (not `RateLimitError`, `DelayedError` or `WaitingChildrenError`); `job.attemptsStarted` counts every move to active. A "final failure" check compares `attemptsMade` with `job.opts.attempts`. — https://docs.bullmq.io/patterns/stop-retrying-jobs#fail-job-when-manual-rate-limit (BullMQ 6.x)
- `maxStartedAttempts` (default unset) fails a job with `UnrecoverableError` after that many starts, stalls included. — https://docs.bullmq.io/api/interfaces/v6.WorkerOptions.html#maxstartedattempts (BullMQ v6)

### Stalled jobs, `maxStalledCount` and lock duration

- `lockDuration` defaults to 30 000 ms; the lock renews automatically every `lockDuration / 2` (`lockRenewTime`), which should stay at its default. — https://docs.bullmq.io/api/interfaces/v6.WorkerOptions.html#lockduration (BullMQ v6)
- A job whose lock lapses (blocked event loop, killed process) is moved back to wait and runs again. — https://docs.bullmq.io/guide/jobs/stalled (BullMQ 6.x)
- `maxStalledCount` defaults to 1: a job that stalls a second time fails with "job stalled more than allowable limit". — https://docs.bullmq.io/guide/jobs/stalled (BullMQ 6.x)
- `stalledInterval` defaults to 30 000 ms between stall checks. — https://docs.bullmq.io/api/interfaces/v6.WorkerOptions.html#stalledinterval (BullMQ v6)
- No processor runs CPU-bound work longer than `lockDuration` without yielding to the event loop; move such work to a sandboxed processor. — https://docs.bullmq.io/guide/jobs/stalled (BullMQ 6.x)
- `skipLockRenewal` and `skipStalledCheck` stay `false`; with `skipLockRenewal` the lock expires after `lockDuration` and the job returns to wait. — https://docs.bullmq.io/api/interfaces/v6.WorkerOptions.html#skiplockrenewal (BullMQ v6)

### At-least-once delivery and idempotent handlers

- Every job is delivered at least once; a job can run again after a worker crash or a lost lock. — https://docs.bullmq.io/ (BullMQ 6.x)
- Every processor is idempotent: running it twice leaves the same final state as running it once. A test runs the handler twice on the same job data and asserts one state change. — https://docs.bullmq.io/patterns/idempotent-jobs (BullMQ 6.x)
- A side effect outside the database (Daraja request, webhook POST, email) checks a stored status or dedupe key before it runs, because a re-run repeats it. — https://docs.bullmq.io/ (BullMQ 6.x)
- A job does one external effect; multi-step work is split into several jobs. — https://docs.bullmq.io/patterns/idempotent-jobs (BullMQ 6.x)
- Worker `failed` and `completed` listeners run only in the process that ran the job; cross-process reactions use `QueueEvents`. — https://docs.bullmq.io/guide/events/ (BullMQ 6.x)
- The `QueueEvents` stream is trimmed to about 10 000 events by default (`streams.events.maxLen`). — https://docs.bullmq.io/guide/events/ (BullMQ 6.x)
- Every Worker and Queue has an `error` listener that logs. — https://docs.bullmq.io/guide/going-to-production#log-errors (BullMQ 6.x)

### Job schedulers and repeatable jobs

- Recurring work uses `queue.upsertJobScheduler(id, repeat, template)`. The legacy `repeat` option, `Repeat` class, `getRepeatableJobs()` and `removeRepeatable*()` were removed in 6.0.0. — https://docs.bullmq.io/changelog (BullMQ 6.0.0)
- Calling `upsertJobScheduler` again with the same id updates the scheduler instead of adding a second one, so calling it at every boot is safe. — https://docs.bullmq.io/guide/job-schedulers (BullMQ 6.x)
- A scheduler makes its next job only when the previous job starts processing; a busy queue runs it less often than `every`. — https://docs.bullmq.io/guide/job-schedulers (BullMQ 6.x)
- An active scheduler always has exactly one job in the delayed state. — https://docs.bullmq.io/guide/job-schedulers (BullMQ 6.x)
- Cron schedules in UTC use `tz: 'UTC'`; the `utc` option was removed in 6.0.0. — https://docs.bullmq.io/guide/job-schedulers (BullMQ 6.x)
- Scheduled sweep handlers tolerate skipped and overlapping ticks: they read a bounded batch and change rows only through status-guarded updates. — https://docs.bullmq.io/guide/job-schedulers (BullMQ 6.x)

### Graceful shutdown

- On `SIGTERM` and `SIGINT`, the process awaits `worker.close()` for every worker, then closes queues and connections, then exits. — https://docs.bullmq.io/guide/going-to-production#gracefully-shut-down-workers (BullMQ 6.x)
- `worker.close()` in the Node SDK waits for active jobs with no built-in timeout; a job cut off by the supervisor is recovered by the stall check (about 30 s by default). — https://docs.bullmq.io/guide/workers/graceful-shutdown (BullMQ 6.x)
- `worker.close(true)` does not wait for active jobs. — https://docs.bullmq.io/api/classes/v6.Worker.html#close (BullMQ v6)
- The process registers `uncaughtException` and `unhandledRejection` handlers that log. — https://docs.bullmq.io/guide/going-to-production#unhandled-exceptions-and-rejections (BullMQ 6.x)
- Before go-live, test three cases: Redis down at startup, a network drop while jobs run, and shutdown with active jobs. — https://docs.bullmq.io/guide/going-to-production#using-node-redis-or-bun-adapters-in-production (BullMQ 6.x)

### Redis and ioredis 6

- The Redis that holds queues runs with `maxmemory-policy noeviction`. — https://docs.bullmq.io/guide/going-to-production#max-memory-policy (BullMQ 6.x)
- The Redis that holds queues has AOF persistence on. — https://docs.bullmq.io/guide/going-to-production#persistence (BullMQ 6.x)
- Worker connections use `maxRetriesPerRequest: null`; BullMQ forces it for workers and prints a warning when it is overridden. — https://docs.bullmq.io/guide/going-to-production#maxretriesperrequest (BullMQ 6.x)
- A Queue used from an HTTP handler has `enableOfflineQueue: false`, so `add` fails fast while Redis is down; Redis must be reachable when that Queue is constructed. — https://docs.bullmq.io/patterns/failing-fast-when-redis-is-down (BullMQ 6.x)
- Without `maxRetriesPerRequest: null`, ioredis rejects pending commands after 20 reconnect attempts. — https://github.com/redis/ioredis/blob/v6.0.0/README.md#auto-reconnect (ioredis 6.0.0)
- ioredis' default `retryStrategy` waits `min(2^(times-1) * 50, 5000)` ms plus up to 199 ms of jitter; returning a non-number stops reconnecting for good. — https://github.com/redis/ioredis/blob/v6.0.0/README.md#auto-reconnect (ioredis 6.0.0)
- ioredis 6 needs Node.js 20 or newer and speaks RESP3 by default; `protocol: 2` keeps the v5 wire protocol. — https://github.com/redis/ioredis/blob/main/CHANGELOG.md (ioredis 6.0.0)
- UNVERIFIED: BullMQ docs say nothing about ioredis 6 or RESP3. BullMQ 6.7.0 declares `ioredis >=5.0.0` as a peer and tests against ioredis 5.11.1 (its dev dependency). Queue integration tests must run on ioredis 6.0.0 with the repo's connection options before this pairing is trusted. — https://registry.npmjs.org/bullmq/latest (BullMQ 6.7.0)
- Upgrade bullmq to 6.6.1 or later within 6.x: 6.4.1, 6.4.2, 6.5.4 and 6.6.1 ship security updates (msgpackr 2.1.3, cron-parser 5.10.3) that 6.3.16 lacks; `bun.lock` pins msgpackr 2.1.0 and cron-parser 5.10.2. — https://docs.bullmq.io/changelog (BullMQ 6.6.1)

### opossum 10 circuit breaker

- `timeout` (default 10 000 ms) makes `fire()` reject with code `ETIMEDOUT` and emit `timeout`; the wrapped action keeps running in the background unless it listens to an abort signal. — https://github.com/nodeshift/opossum/blob/v10.0.0/lib/circuit.js (opossum 10.0.0)
- A result that arrives after `ETIMEDOUT` is dropped: no `success` event and no resolved value reach the caller. — https://github.com/nodeshift/opossum/blob/v10.0.0/lib/circuit.js (opossum 10.0.0)
- `ETIMEDOUT` around a money-moving call (STK push, B2C, reversal) means "outcome unknown": record it, then confirm through a status query or callback before marking the payment failed or sending it again. — https://github.com/nodeshift/opossum/blob/v10.0.0/lib/circuit.js (opossum 10.0.0)
- The wrapped HTTP call has its own deadline no longer than the breaker `timeout` (for example `AbortSignal.timeout`), so the request stops when the breaker gives up. — https://github.com/nodeshift/opossum/blob/v10.0.0/README.md#abortcontroller-support (opossum 10.0.0)
- The `abortController` option is one controller per breaker: one timeout aborts the shared signal for every call in flight on that breaker. `autoRenewAbortController` replaces it only on `halfOpen` or `closed`. — https://github.com/nodeshift/opossum/blob/v10.0.0/lib/circuit.js (opossum 10.0.0)
- Each breaker rejection code is mapped explicitly: `EOPENBREAKER` (open), `ESEMLOCKED` (`capacity` reached), `ESHUTDOWN` (after `shutdown()`), `ETIMEDOUT` (timeout). — https://github.com/nodeshift/opossum/blob/v10.0.0/lib/circuit.js (opossum 10.0.0)
- Defaults: `errorThresholdPercentage` 50, `resetTimeout` 30 000 ms, `rollingCountTimeout` 10 000 ms in 10 buckets, `volumeThreshold` 0, `capacity` `Number.MAX_SAFE_INTEGER`. — https://github.com/nodeshift/opossum/blob/v10.0.0/lib/circuit.js (opossum 10.0.0)
- `errorFilter` keeps business rejections (for example a 4xx validation error) from counting toward opening the breaker. — https://github.com/nodeshift/opossum/blob/v10.0.0/lib/circuit.js (opossum 10.0.0)
- A breaker that is no longer needed is shut down with `breaker.shutdown()` to free its listeners and timers. — https://github.com/nodeshift/opossum/blob/v10.0.0/README.md (opossum 10.0.0)
- opossum 10 drops Node.js 20 support. — https://github.com/nodeshift/opossum/blob/v10.0.0/CHANGELOG.md (opossum 10.0.0)

### Queue metrics

- BullMQ's built-in metrics need `metrics: { maxDataPoints }` with the same value on every worker; `queue.getMetrics('completed' | 'failed')` returns per-minute counts. — https://docs.bullmq.io/guide/metrics/ (BullMQ 6.x)

## Project decisions

- Queue names are `senly-<id>` with ids `webhook-delivery`, `payment-process`, `invoice-process`, `subscription-process`, plus `email-delivery` when an email adapter is set and `test-clock-advance` when test clocks are on. The prefix is part of the queue name; the BullMQ key prefix stays the default. — `packages/senly/src/queue/constant.ts`, `packages/senly/src/queue/queues/queue.config.ts`, `packages/senly/src/context/init.ts`
- Each queue gets `defaultJobOptions` from one table: webhook 9 attempts with a custom schedule (0 s, 5 min, 30 min, 2 h, 5 h, 10 h, 18 h ×3, ±25 % jitter); payment 3 attempts, exponential from 10 s, jitter 0.5; invoice and subscription 3 attempts from 60 s; email 4 attempts from 30 s; test clock 1 attempt. — `packages/senly/src/queue/constant.ts`, `packages/senly/src/queue/queues/queue.config.ts`
- Retention: completed jobs `{ age: 86400, count: 10000 }`, failed jobs `{ age: 604800, count: 50000 }`; apps can override per queue through `options.queues`. — `packages/senly/src/queue/constant.ts` (`DEFAULT_QUEUE_JOB_RETENTION`), `packages/senly/src/queue/queues/queue.config.ts`
- Worker options set only `connection`, `concurrency` and `limiter` per queue (webhook 10 / 200 per s, payment 5 / 50 per s, invoice 5 / 30 per s, subscription 5 / 20 per s, email 10 / 100 per s, test clock 10 / 50 per s). `lockDuration`, `stalledInterval`, `maxStalledCount` and `metrics` stay at BullMQ defaults. — `packages/senly/src/queue/workers/worker.config.ts` (`workerOpts`), `packages/senly/src/queue/constant.ts`
- Job ids are built in one file, prefix plus business key: `wh-<delivery>`, `pay-init-<payment_intent>`, `refund-init-<refund>`, `c2b-verify-<transaction>-<attempt>` and `sub-dun-<subscription>-<invoice>-<attempt>`. `sc-<payment_intent>-<ms>`, `clock-advance-<id>-<uuid>` and `email-<type>-<customer>-<uuid>` are unique per call and never dedupe. Caller `opts` are spread after `jobId`, so a caller can override it. — `packages/senly/src/queue/queues/jobs.ts`
- `webhook-reconcile`, `cb-<provider_event_id>` (sha256 hex), `refund-result-<provider_event_id>`, `inv-fin-`, `inv-ac-`, `inv-void-<invoice>`, `sub-renew-<subscription>-<period_end_unix>`, `sub-trial-`, `sub-cancel-`, `sub-pause-` and `sub-resume-<subscription>` are `deduplication` ids (simple mode) with generated job ids: a second add is ignored while the first job waits, is delayed or runs, and runs once the first completes or fails for good. A caller that passes its own `jobId` gets that id and no deduplication. — `packages/senly/src/queue/queues/jobs.ts`
- Under the job-id rules above, a re-add is a no-op while the earlier job is retained: `wh-`, `pay-init-` and `refund-init-` for up to 24 h after completion and 7 days after a final failure. — `packages/senly/src/queue/queues/jobs.ts`
- Database rows, not job ids, are the idempotency guard: webhook deliveries are claimed with a status-guarded update (`PENDING`/`RETRYING` → `PROCESSING`) before sending, and the reconcile sweep reclaims `PROCESSING` rows older than 10 minutes. Payment and refund state changes go through `update*StatusIfCurrent` inside `atomicStateChange`, which writes the status and an `events` row with an idempotency key in one transaction. — `packages/senly/src/queue/workers/worker.config.ts`, `packages/senly/src/atom/atomic-state-change.ts`
- Final failure is decided in `failed` listeners: the payment worker marks a payment intent or refund failed only on `UnrecoverableError` or when `attemptsMade >= opts.attempts`; the webhook worker sets `next_retry_at` or `FAILED`. Non-retryable errors are thrown as `UnrecoverableError` (test clocks disabled, initiation refusal, non-retryable email errors). — `packages/senly/src/queue/workers/worker.config.ts`, `packages/senly/src/queue/workers/worker.ts`
- 13 Job Schedulers are upserted at boot inside a `try`/`catch` that logs and continues; every template uses `removeOnComplete: true` and `removeOnFail: { count: 100 }`. Intervals: webhook reconcile, renewal, trial-end and resume checks 60 s; payment status poll 30 s; auto-finalize, refund sweep, ledger conservation and checkout expiry 5 min; Daraja pull sweep 10 min (only when pull is configured); invoice dunning, subscription dunning and benefit fulfillment 15 min. Each sweep handles at most 100 rows per run. — `packages/senly/src/queue/scheduler.ts`, `packages/senly/src/context/init.ts`, `packages/senly/src/queue/workers/worker.config.ts` (`SCHEDULED_CHECK_BATCH_LIMIT`)
- `removeScheduledJobs` removes 12 of the 13 schedulers; it does not remove `benefit-fulfillment-sweep`. — `packages/senly/src/queue/scheduler.ts`
- Breaker typings come from `@types/opossum` 8.1.9 (DefinitelyTyped `latest`; no 10.x typings exist) while the runtime is opossum 10.0.0; check options against `lib/circuit.js` 10.0.0, not the typings. — `packages/senly/package.json`, `bun.lock`
- Workers are not started in Studio runs (`isStudioRun()`). — `packages/senly/src/context/init.ts`
- The queue connection reuses the app's ioredis options (host, port, db, username, password), sets `tls: {}` when the source client has any TLS options (so custom TLS fields are dropped), and sets `maxRetriesPerRequest: null` and `enableReadyCheck: false`. Queues and Workers share this one options object, so producers do not fail fast. A REST-only Redis adapter without `queueConnection` stops boot with a `SenlyError`. — `packages/senly/src/redis/queue-connection.ts`, `packages/senly/src/context/init.ts`
- Shutdown: the instance `createSenly` returns has `close()`, which closes that instance only: its workers first (`worker.close()` waits for active jobs), then its breakers, plugin job workers and queues, then flushes logs. Repeated calls share one promise, and on an instance already replaced `close()` closes nothing new. A replacing instance waits at most 5 s for the previous one to close. No `SIGTERM`/`SIGINT` handler closes workers; the app calls `close()`, and the only signal handlers are the logger's flush handlers. `closeRunningSenly` is not in the package `exports`. — `packages/senly/src/init/base.ts`, `packages/senly/src/runtime/instance.ts`, `packages/senly/src/context/init.ts`, `packages/logger/src/logger.ts`, `packages/senly/package.json`
- Circuit breakers: `provider:daraja` (timeout 30 000 ms, threshold 50 %, reset 30 000 ms, window 60 000 ms in 6 buckets, `volumeThreshold` 5) and one breaker per webhook endpoint (timeout 10 000 ms, reset 60 000 ms, window 300 000 ms in 10 buckets, `volumeThreshold` 10). Neither sets `abortController`, `errorFilter` or `capacity`. Test-clock calls skip the Daraja breaker. `EOPENBREAKER` maps to `provider_unavailable`. — `packages/senly/src/circuit-breaker/index.ts`, `packages/senly/src/circuit-breaker/webhook-circuit-breaker.ts`, `packages/senly/src/queue/workers/worker.ts` (`fireDaraja`), `packages/senly/src/payments/payment-error.ts`
- Daraja POSTs go through `@better-fetch/fetch` with no abort signal, so a Daraja call keeps running after the 30 s breaker timeout. The webhook POST uses `AbortSignal.timeout(10_000)`, equal to its breaker timeout. — `packages/senly/src/providers/daraja/client.ts`, `packages/senly/src/utils/fetch.ts`, `packages/senly/src/queue/workers/webhook-request.ts`
- The per-endpoint webhook breaker map is never pruned; `shutdownWebhookBreakers` exists but has no caller. — `packages/senly/src/circuit-breaker/webhook-circuit-breaker.ts`
- Job data carries `phone_number` and `raw_callback` (payment jobs) and `to` (email jobs) in clear text; failed jobs keep them in Redis for up to 7 days. — `packages/senly/src/types/queues.interface.ts`, `packages/senly/src/queue/constant.ts`
- CI and test Redis is `redis:7-alpine`; the Studio fixture runs it with `--appendonly no`. — `.github/workflows/e2e.yml`, `packages/senly/tests/support/redis-harness.ts`, `apps/studio-fixture/src/containers.ts`

## Conflicts

- Deduplication `reschedule`: docs.bullmq.io documents `deduplication.reschedule`, but the installed 6.3.16 `DeduplicationOptions` type does not have it. The docs site tracks the newest 6.x, not the installed version.
- Stall wording: the Workers guide says `stalledInterval` is the period in which the worker tells BullMQ it is still working; the `WorkerOptions` reference says `stalledInterval` is the time between stall checks and `lockRenewTime` (half of `lockDuration`) is the renewal period.
- Reconnect timing: ioredis 6.0.0 documents a default `retryStrategy` capped at 5 s; BullMQ's going-to-production page documents a 1 s to 20 s strategy "for ioredis connections created inside BullMQ". Neither page says which applies when BullMQ receives a plain options object without `retryStrategy`, which is how this repo connects.
- Producer connections: BullMQ recommends `enableOfflineQueue: false` for `Queue` instances and the default offline queue for `Worker` instances; ioredis 6.0.0 keeps the offline queue on by default for every client. A single shared options object cannot follow both.
