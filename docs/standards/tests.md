# Tests standards

Last checked: 2026-11-05

## Sources

| Source                                                                                                                            | Version/edition                        | URL                                                                                   | How currency was confirmed                                                                                                                                        |
| --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vitest guide: Test Projects                                                                                                       | 5.x docs; installed 5.0.5              | https://vitest.dev/guide/projects                                                     | npm registry `latest` is 5.1.0 (2026-11-02); no 6.x tag. vitest.dev serves the 5.x line. Features added in 5.1 are flagged per rule from the 5.1.0 release notes. |
| Vitest guide: Parallelism                                                                                                         | 5.x docs; installed 5.0.5              | https://vitest.dev/guide/parallelism                                                  | Same as above.                                                                                                                                                    |
| Vitest guide: Improving Performance (isolation, sharding)                                                                         | 5.x docs; installed 5.0.5              | https://vitest.dev/guide/improving-performance                                        | Same as above.                                                                                                                                                    |
| Vitest API: `vi` (waitFor, waitUntil, fake timers, stubEnv, spies)                                                                | 5.x docs; installed 5.0.5              | https://vitest.dev/api/vi                                                             | Same as above.                                                                                                                                                    |
| Vitest guide: Fake timers                                                                                                         | 5.x docs; installed 5.0.5              | https://vitest.dev/guide/mocking/timers                                               | Same as above.                                                                                                                                                    |
| Vitest API: `test` (skipIf, concurrent, each, for, options)                                                                       | 5.x docs; installed 5.0.5              | https://vitest.dev/api/test                                                           | Same as above.                                                                                                                                                    |
| Vitest guide: Test Context                                                                                                        | 5.x docs; installed 5.0.5              | https://vitest.dev/guide/test-context                                                 | Same as above.                                                                                                                                                    |
| Vitest API: `expect` (poll, assertions)                                                                                           | 5.x docs; installed 5.0.5              | https://vitest.dev/api/expect                                                         | Same as above.                                                                                                                                                    |
| Vitest config: isolate, fileParallelism, maxConcurrency, sequence, testTimeout, hookTimeout, fakeTimers, unstubEnvs, restoreMocks | 5.x docs; installed 5.0.5              | https://vitest.dev/config/                                                            | Same as above.                                                                                                                                                    |
| Vitest migration guide: Migrating to Vitest 5.0                                                                                   | 5.0                                    | https://vitest.dev/guide/migration                                                    | Read in full for 4.x → 5.0 breaking changes and removals.                                                                                                         |
| Vitest v5.1.0 release notes                                                                                                       | 5.1.0 (2026-11-02)                     | https://github.com/vitest-dev/vitest/releases/tag/v5.1.0                              | Official repo release; lists features absent from installed 5.0.5.                                                                                                |
| npm registry: vitest                                                                                                              | dist-tags checked 2026-11-05           | https://registry.npmjs.org/vitest                                                     | `latest` 5.1.0, `beta` 5.1.0-beta.1. No newer major.                                                                                                              |
| PostgreSQL 16: TRUNCATE                                                                                                           | 16                                     | https://www.postgresql.org/docs/16/sql-truncate.html                                  | Matches the server major in the test harness (`postgres:16-alpine`).                                                                                              |
| GitHub Actions runner image: Ubuntu 24.04 (`ubuntu-latest`)                                                                       | main branch readme, checked 2026-11-05 | https://github.com/actions/runner-images/blob/main/images/ubuntu/Ubuntu2404-Readme.md | Lists Docker Server 28.0.4; README maps `ubuntu-latest` to 24.04.                                                                                                 |
| Owner rule: how to write code (§4 edge cases)                                                                                     | Owner rule, always applies             | `~/.omp/agent/rules/how-to-write-code.md`                                             | Owner-maintained file.                                                                                                                                            |
| Owner rule: verifying UI work ("Tests still earn their place")                                                                    | Owner rule, always applies             | `~/.omp/agent/rules/ui-verification.md`                                               | Owner-maintained file.                                                                                                                                            |
| Owner test rules for the billing fixes                                                                                            | Owner brief, 2026-11-05                | Task brief for this standards file                                                    | Given directly by the owner's orchestrator.                                                                                                                       |

## Checklist

### What a test proves

- Each test asserts a consumer-visible result: an HTTP status and body, a stored row, a ledger balance, an emitted webhook or event, or a thrown error code. — Owner test rules (2026-11-05)
- Each test would fail on a plausible bug; a test with no such bug is deleted, not kept for coverage. — `~/.omp/agent/rules/ui-verification.md` (owner rule)
- A bug fix adds a test that fails on the code before the fix and passes after it. — Owner test rules (2026-11-05)
- No wiring tests: never assert only that a module exports a name, a route is mounted, or a function was called with the arguments the test just passed in. — Owner test rules (2026-11-05)
- No source-text tests: never read a `.ts` or `.tsx` source file and assert on its text. — Owner test rules (2026-11-05)
- No tautology tests: expected values are literals or come from an independent oracle, never from the function under test or a helper it shares. — Owner test rules (2026-11-05)
- Every behaviour change covers four inputs: empty, exactly one item, a very large input with the size stated in the title, and invalid input. — `~/.omp/agent/rules/how-to-write-code.md` §4 (owner rule)
- Amount inputs cover 0, 1, the largest allowed amount and one above it, plus a negative and a non-integer amount. — `~/.omp/agent/rules/how-to-write-code.md` §4 (owner rule)
- Tests at a boundary assert both sides: the last accepted value and the first rejected value. — Owner test rules (2026-11-05)
- Money and state tests assert invariants after the operation: debits equal credits, one settlement per intent, terminal statuses never change. — Owner test rules (2026-11-05)
- Concurrency tests start at least 2 identical operations at once, wait with `Promise.allSettled`, and assert both every outcome and the exactly-once effect (one invoice, one ledger group, one charge). — Owner test rules (2026-11-05)
- Concurrency tests run against real Postgres, not the staged-transaction fake. — Owner test rules (2026-11-05)

### Determinism and isolation

- No fixed sleeps to wait for async work; wait with `vi.waitFor` or `vi.waitUntil`. — https://vitest.dev/api/vi#vi-waitfor (5.x)
- Every `vi.waitFor` and `vi.waitUntil` on Postgres, Redis or a queue passes an explicit `timeout`; the default is 1000 ms with a 50 ms interval. — https://vitest.dev/api/vi#vi-waitfor (5.x)
- `vi.waitFor` retries while the callback throws; `vi.waitUntil` stops at the first throw and retries only on a falsy return. — https://vitest.dev/api/vi#vi-waituntil (5.x)
- The `message` option of `vi.waitFor` and `vi.waitUntil` is not used: it ships in 5.1.0, not in installed 5.0.5. — https://github.com/vitest-dev/vitest/releases/tag/v5.1.0 (5.1.0)
- Under fake timers, `vi.waitFor` and `vi.waitUntil` advance timers by `interval` before every check. — https://vitest.dev/guide/mocking/timers#automatic-advancing (5.x)
- Code that reads the clock is tested with `vi.useFakeTimers` and `vi.setSystemTime`, never against wall-clock time. — https://vitest.dev/api/vi#vi-setsystemtime (5.x)
- `vi.setSystemTime` does not fire timers; timers run only through `vi.advanceTimersByTimeAsync` or `vi.runAllTimersAsync`. — https://vitest.dev/api/vi#vi-setsystemtime (5.x)
- Timer callbacks that await promises are advanced with the `Async` variants (`advanceTimersByTimeAsync`, `runAllTimersAsync`). — https://vitest.dev/api/vi#vi-advancetimersbytimeasync (5.x)
- `vi.useRealTimers()` runs in `afterEach` or `onTestFinished` after every fake-timer test; it discards pending fake timers. — https://vitest.dev/api/vi#vi-userealtimers (5.x)
- `toFake` never includes `nextTick`: faking it under the default `forks` pool hangs. — https://vitest.dev/api/vi#vi-usefaketimers (5.x)
- Fake timers and `vi.setSystemTime` also mock `Temporal` since 5.0; pass `toNotFake: ["Temporal"]` to keep it real. — https://vitest.dev/guide/migration (5.0)
- Fake timers for `node:timers` and `node:timers/promises` are not available: they ship in 5.1.0. — https://github.com/vitest-dev/vitest/releases/tag/v5.1.0 (5.1.0)
- Env changes use `vi.stubEnv` and are undone with `vi.unstubAllEnvs()` in `afterEach`. — https://vitest.dev/api/vi#vi-unstuballenvs (5.x)
- `unstubEnvs` and `restoreMocks` config stay off while any test runs concurrently: one test finishing restores values another test still uses. — https://vitest.dev/config/unstubenvs (5.x)
- Spies from `vi.spyOn` are restored with `vi.restoreAllMocks()` or `mockRestore()` in `afterEach`. — https://vitest.dev/api/vi#vi-restoreallmocks (5.x)
- Mock calls are recorded inside the test body: `clearMocks` defaults to `true` in 5.0 and clears history recorded in `beforeAll` or at module top level. — https://vitest.dev/guide/migration (5.0)
- `vi.mock`, `vi.unmock` and `vi.hoisted` appear only at module top level; nested calls throw in 5.0. — https://vitest.dev/guide/migration (5.0)
- Every `.resolves` and `.rejects` assertion is awaited; an unawaited one fails the test in 5.0. — https://vitest.dev/guide/migration (5.0)
- `toThrow` gets a specific code or message substring, never `""`, which matches any error in 5.0. — https://vitest.dev/guide/migration (5.0)
- `expect.poll` gets a `timeout` that covers the slowest expected attempt; it rejects on timeout in 5.0. — https://vitest.dev/api/expect#poll (5.x)
- Tests inside one file run in order unless marked `concurrent`; `concurrent` is used only when tests share no state. — https://vitest.dev/guide/parallelism (5.x)
- Concurrent tests use `expect` from the test context, not the imported global. — https://vitest.dev/api/test#test-concurrent (5.x)
- `test.sequential`, `describe.sequential` and the `sequential` option are not used: removed in 5.0; use `{ concurrent: false }`. — https://vitest.dev/guide/migration (5.0)
- `isolate` stays `true` (the default): each file runs in its own fork. — https://vitest.dev/config/isolate (5.x)
- A new or changed suite passes under `vitest run --sequence.shuffle`. — https://vitest.dev/config/sequence#sequence-shuffle (5.x)
- Randomised tests use a seeded PRNG with a fixed seed; `Math.random()` is used only for unique ids. — Owner test rules (2026-11-05)
- Per-test unique data (emails, references) comes from a per-file counter, not `Date.now()`, which repeats within one millisecond. — Owner test rules (2026-11-05)
- Integration `beforeEach` empties every table with `TRUNCATE ... RESTART IDENTITY CASCADE`, so ids and rows never leak between tests. — https://www.postgresql.org/docs/16/sql-truncate.html (16)
- A test that can deadlock races its work against a timer that rejects with a named message, and calls `.unref()` on that timer. — Owner test rules (2026-11-05)

### Timeouts and skips

- Container `beforeAll` hooks pass an explicit hook timeout; the Node default `hookTimeout` is 10 000 ms. — https://vitest.dev/config/hooktimeout (5.x)
- Tests that run longer than 5000 ms (the Node default `testTimeout`) pass a per-test `timeout`. — https://vitest.dev/config/testtimeout (5.x)
- Environment-dependent suites use `describe.skipIf(...)`, not an `if` around the body. — https://vitest.dev/api/test#test-skipif (5.x)
- `test.for` is used over `test.each` when the case needs the test context; `$name` placeholders render strings without quotes in 5.0. — https://vitest.dev/api/test#test-for (5.x)

### Projects, workers and sharding

- Inline projects in `vitest.config.ts` inherit root options, including `resolve.alias`, since 5.0 (`extends: true` default). — https://vitest.dev/guide/projects#configuration (5.x)
- Every project has a unique name. — https://vitest.dev/guide/projects (5.x)
- Test files resolve fixture paths from `import.meta.url`: `process.cwd()` is where Vitest started, not the project root. — https://vitest.dev/guide/projects (5.x)
- Sharding splits files, not tests: a suite over 2 minutes is split into several files so one shard does not carry it. — https://vitest.dev/guide/improving-performance#sharding (5.x)
- Merged shard reports use `--reporter=blob` and `--merge-reports`; 5.0 writes them to `.vitest/blob/`, and `.vitest` is git-ignored before any reporter writes there. — https://vitest.dev/guide/migration (5.0)
- Code that reads `VITEST_POOL_ID` or `VITEST_WORKER_ID` treats them as 1-based (5.0). — https://vitest.dev/guide/migration (5.0)
- Integration tests run in CI: `ubuntu-latest` (Ubuntu 24.04) ships Docker Server 28.0.4, so Docker-gated suites are not skipped there. — https://github.com/actions/runner-images/blob/main/images/ubuntu/Ubuntu2404-Readme.md (main, 2026-11-05)

## Project decisions

- Runner: one root `vitest.config.ts`, `globals: true`, `passWithNoTests: true`; inline project `root` excludes `packages/svelte/**` and `packages/vue/**`, which join as directory projects only when Vitest starts at the repo root. — `vitest.config.ts`
- Aliases `@/core` → `packages/senly/src`, `@/test-support` → `packages/senly/tests/support`, `@` → `packages/schema/src`, mirrored in `tsconfig.vitest.json`. — `vitest.config.ts`, `tsconfig.vitest.json`
- Package scripts reuse the root config: `vitest run --config ../../vitest.config.ts tests`. — `packages/senly/package.json`
- Test types are checked with `bun run typecheck:test` (`tsc --project tsconfig.vitest.json`). — `package.json`
- Tests live in `packages/<pkg>/tests/`, not beside source; folders mirror source areas (`payments`, `ledger`, `queue`, `idempotency`, `invariants`, ...). — `packages/senly/tests/`
- API route tests live in `tests/api/routes/<resource>/`. — `packages/senly/tests/api/routes/`
- Defect-reproduction suites live in `tests/stress/<area>/` (`ledger`, `metering`, `payments`, `subscriptions`). — `packages/senly/tests/stress/`
- Exception: `packages/schema` keeps its 29 tests beside source in `src/`. — `packages/schema/src/`
- `*.integration.test.ts` needs Docker (Postgres, Redis or both); `*.test.ts` runs in-process without Docker. 116 integration files exist. — `packages/senly/tests/payments/`
- File names are kebab-case and name the behaviour under test: `callback-amount-mismatch.integration.test.ts`. — `packages/senly/tests/payments/callback-amount-mismatch.integration.test.ts`
- Containers: `startTestContainer` names each container `<prefix>-<pid>-<8 hex>`, binds a random port on 127.0.0.1, and removes the container on any startup error. — `packages/senly/tests/support/docker-container.ts`
- Postgres harness: `createTestDatabase()` starts `postgres:16-alpine`, waits up to 60 s, loads `schema.pg.sql`, and returns `{ connectionString, pool, adapter, internalAdapter, reset, teardown }`. — `packages/senly/tests/support/pg-harness.ts`
- `reset()` truncates every table in `public` with `restart identity cascade`. — `packages/senly/tests/support/pg-harness.ts`
- Redis harness: `createTestRedis()` starts `redis:7-alpine`, waits up to 30 s, and returns a BullMQ `connection`. — `packages/senly/tests/support/redis-harness.ts`
- Skip without Docker: `const skip = integrationUnavailableReason();` then `describe.skipIf(skip !== null)(...)`; Redis suites use `redisUnavailableReason()`, test-clock suites `testClockUnavailable()`. — `packages/senly/tests/payments/rail-races.integration.test.ts`
- Integration lifecycle: `beforeAll(createTestDatabase, 120_000)`, `afterAll(() => kit?.teardown())`, `beforeEach(() => kit.reset())`. — `packages/senly/tests/payments/rail-races.integration.test.ts`
- Full-instance tests boot through the test-clock harness, which sets Daraja env with `vi.stubEnv` and drives the Daraja simulator. — `packages/senly/tests/support/test-clock-harness.ts`
- Unit tests of commit order without a database use `createStagedTransaction()`. — `packages/senly/tests/support/staged-transaction.ts`
- Integration tests fake only `Date`: `vi.useFakeTimers({ toFake: ["Date"] })` plus `vi.setSystemTime(...)`. — `packages/senly/tests/api/routes/subscription-items/subscription-items.integration.test.ts`
- No `vi.mock` anywhere in the repo; fakes are the real harnesses, the Daraja simulator, `vi.spyOn` and `vi.stubEnv`. — `packages/senly/tests/support/test-clock-harness.ts`
- Invariant checks use `assertInvariants`, `conservation`, `oneToOneSettlement` and `terminalMonotonicity` from `@/core/invariants`. — `packages/senly/tests/payments/rail-races.integration.test.ts`
- Concurrency tests use `Promise.allSettled` (38 files) and a local `withDeadlockGuard` race. — `packages/senly/tests/payments/rail-races.integration.test.ts`
- Randomised tests use a local `seededRandom(seed)` with a fixed seed. — `packages/senly/tests/api/routes/invoices/invoice-lifecycle-random.integration.test.ts`
- Titles: `it` and `test` both appear (759 and 873 in `packages/senly/tests`). Titles are present-tense statements of behaviour, lower-case unless they start with an identifier, never "should" (0 of 4955): "twenty racing renewals of one period create one invoice and consume credits once". — `packages/senly/tests/api/routes/meters/usage-stress.integration.test.ts`
- `describe` names the unit or route ("GET /benefits/:token (portal summary)"); Docker suites end in "(real Postgres)" or "(real PostgreSQL)". — `packages/senly/tests/payments/rail-races.integration.test.ts`
- Loop assertions pass the case id as the `expect` message: `expect(page, entry.code)`. — `apps/docs/tests-unit/error-reference.test.ts`
- CI runs `bunx vitest run --shard=N/4` on 4 shards, `fail-fast: false`, 20-minute job timeout; shard reports are not merged. — `.github/workflows/ci.yml`

## Conflicts

- Vitest's performance guide suggests `isolate: false` for Node projects that clean up their state; the owner requires isolated tests. The repo keeps the default `isolate: true`. — https://vitest.dev/guide/improving-performance#test-isolation vs owner test rules
- Vitest's parallelism guide suggests `fileParallelism: false` for tests sharing a database; the repo gives each file its own container instead. Both meet the isolation rule. — https://vitest.dev/guide/parallelism vs `packages/senly/tests/support/pg-harness.ts`
- The owner bans wiring tests; `packages/senly/tests/index.test.ts` has "exposes the webhooks package", which checks an export. Not changed without the owner's approval.
- The owner requires deterministic data; `packages/senly/tests/payments/rail-races.integration.test.ts` builds emails from `Date.now()`. Not changed without the owner's approval.
- vitest.dev documents 5.1 while 5.0.5 is installed; the `message` option of `vi.waitFor`/`vi.waitUntil`, `Temporal` arguments to `vi.setSystemTime`, and `node:timers` faking appear in the docs but not in 5.0.5. — https://github.com/vitest-dev/vitest/releases/tag/v5.1.0
