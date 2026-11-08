# Server standards

Last checked: 2026-11-05

## Sources

| Source                                                                                              | Version/edition                                 | URL                                                                         | How currency was confirmed                                                                                                                                                        |
| --------------------------------------------------------------------------------------------------- | ----------------------------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Announcing TypeScript 7.0 (TypeScript team blog)                                                    | 7.0, 2026-07-08; installed 7.0.2                | https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/        | npm `latest` is 7.0.2 = root `package.json`. `beta` 7.1.0-beta (2026-10-20) and nightly `next` exist; no 8.x. `bun.lock` also holds typescript 6.0.3 for a transitive dependency. |
| TSConfig reference                                                                                  | site serves current 7.x                         | https://www.typescriptlang.org/tsconfig/                                    | Official TypeScript docs; flags checked against the 7.0 release post.                                                                                                             |
| Node.js `node:async_hooks` Asynchronous context tracking                                            | v24 line (page shows v24.22.2)                  | https://nodejs.org/docs/latest-v24.x/api/async_context.html                 | Root and `packages/senly/package.json` set `"engines": { "node": ">=24" }`. AsyncLocalStorage is Stability 2 (Stable) since v16.4.0.                                              |
| Bun docs: Node.js compatibility                                                                     | Bun 1.4.4 (npm `latest`); repo pins `bun@1.4.3` | https://bun.com/docs/runtime/nodejs-compat                                  | npm registry `bun` `latest` 1.4.4; repo `packageManager` is `bun@1.4.3`.                                                                                                          |
| Bun docs: bunx                                                                                      | same                                            | https://bun.com/docs/pm/bunx                                                | Same as above.                                                                                                                                                                    |
| Bun docs: Bundler (`--target node`)                                                                 | same                                            | https://bun.com/docs/bundler                                                | Same as above.                                                                                                                                                                    |
| CWE-362 Concurrent Execution using Shared Resource with Improper Synchronization ('Race Condition') | CWE 5.0 (2026-10-28)                            | https://cwe.mitre.org/data/definitions/362.html                             | cwe.mitre.org names CWE List Version 5.0; entry page last updated 2026-10-28.                                                                                                     |
| CWE-367 Time-of-check Time-of-use (TOCTOU) Race Condition                                           | CWE 5.0 (2026-10-28)                            | https://cwe.mitre.org/data/definitions/367.html                             | Same as above.                                                                                                                                                                    |
| CWE-841 Improper Enforcement of Behavioral Workflow                                                 | CWE 5.0 (2026-10-28)                            | https://cwe.mitre.org/data/definitions/841.html                             | Same as above.                                                                                                                                                                    |
| PostgreSQL 16 manual §13.2, §13.3, §13.4, §13.5, §3.4                                               | 16                                              | https://www.postgresql.org/docs/16/mvcc-serialization-failure-handling.html | Server major matches `postgres:16-alpine` in the test harness. Full data-layer source list is in `docs/standards/data.md`.                                                        |
| Drizzle ORM `node-postgres` session (installed source)                                              | 0.45.4                                          | https://orm.drizzle.team/docs/transactions                                  | npm `latest` 0.45.4 = installed; behaviour read from `node_modules/.bun/drizzle-orm@0.45.4*/drizzle-orm/node-postgres/session.js`.                                                |

## Checklist

### TypeScript 7

- Keep `strict: true`; it is the 7.0 default and enables the whole strict family (`strictNullChecks`, `useUnknownInCatchVariables`, `noImplicitAny` and more) — https://www.typescriptlang.org/tsconfig/ (TypeScript 7.0)
- Keep `noUncheckedIndexedAccess: true`; index reads (`rows[0]`, `record[key]`) are `T | undefined` and must be checked before use — https://www.typescriptlang.org/tsconfig/ (TypeScript 7.0)
- Keep `verbatimModuleSyntax: true`; type-only imports must use `import type` — https://www.typescriptlang.org/tsconfig/ (TypeScript 7.0)
- Treat `catch (error)` as `unknown` and narrow with `instanceof` or `isApiError` before reading fields — https://www.typescriptlang.org/tsconfig/ (TypeScript 7.0, `useUnknownInCatchVariables` under `strict`)
- Keep `types` listed explicitly (`["node", "bun"]`); 7.0 defaults `types` to `[]` — https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/ (7.0)
- Do not add `baseUrl`, `moduleResolution: node`/`node10`/`classic`, `downlevelIteration`, `target: es5`, or `esModuleInterop: false`; 7.0 rejects them — https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/ (7.0)
- Use `import … with { … }` for import attributes, never `asserts` — https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/ (7.0)
- Do not run `tsc` with file arguments in a directory that has a `tsconfig.json`; 7.0 needs `--ignoreConfig` for that — https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/ (7.0)
- Model money-moving states as string-literal unions and switch over them exhaustively (`never` check in `default`); a missing case must fail `tsc` — https://www.typescriptlang.org/tsconfig/ (TypeScript 7.0, `strictNullChecks`)
- Never cast a database row or provider payload to a domain type with `as`; parse it (zod) or narrow it — https://www.typescriptlang.org/tsconfig/ (TypeScript 7.0)

### Runtime and AsyncLocalStorage

- Server code in `packages/*/src` runs on Node ≥ 24; do not call `Bun.*` or import `bun:*` there, since `bun build --target node` does not polyfill them — https://bun.com/docs/bundler (Bun 1.4.4)
- `bunx vitest` runs Vitest under Node because the bin has a `#!/usr/bin/env node` shebang; only `bunx --bun` switches to the Bun runtime — https://bun.com/docs/pm/bunx (Bun 1.4.4)
- Carry transaction context with `AsyncLocalStorage.run(store, fn)`; never use `enterWith` (Stability 1, leaks the store into following synchronous code) — https://nodejs.org/docs/latest-v24.x/api/async_context.html (Node v24)
- The store is only visible inside the `run` callback and async work it starts; anything scheduled outside it (timers started earlier, event emitters, callback APIs) sees no store — https://nodejs.org/docs/latest-v24.x/api/async_context.html (Node v24)
- Promisify callback-based APIs or bind them with `AsyncResource` before calling them inside a transaction; raw callbacks can lose the store — https://nodejs.org/docs/latest-v24.x/api/async_context.html (Node v24)
- Under Bun, AsyncLocalStorage context does not reach `Worker`, `MessagePort` or `BroadcastChannel` events; never hand transaction work to them — https://bun.com/docs/runtime/nodejs-compat (Bun 1.4.4)
- Money-moving code must not run with the single-slot ALS polyfill: it holds one global store, so concurrent requests overwrite each other's context — https://cwe.mitre.org/data/definitions/362.html (CWE 5.0)

### Transactions in server code

- Every multi-statement money change (payment settle, refund, invoice payment, ledger posting, credit grant) runs inside one `runWithTransaction` call — https://cwe.mitre.org/data/definitions/362.html (CWE 5.0)
- Inside `runWithTransaction`, query only through the adapter from `getCurrentAdapter(...)` or the internal adapter's hooks; a captured outer adapter runs outside the transaction — https://orm.drizzle.team/docs/transactions (drizzle-orm 0.45.4)
- No network I/O (Daraja, Redis, HTTP webhooks, email) inside the transaction callback; queue it with `queueAfterTransactionHook` so it runs after commit — https://www.postgresql.org/docs/16/explicit-locking.html (16)
- The transaction callback must be safe to run more than once; `runWithTransaction` re-runs it on deadlock, and Postgres requires retrying "the complete transaction, including all logic" — https://www.postgresql.org/docs/16/mvcc-serialization-failure-handling.html (16)
- A nested `runWithTransaction` joins the outer transaction with no savepoint; never catch a database error from it and keep querying, because the whole block is aborted (25P02) — https://www.postgresql.org/docs/16/tutorial-transactions.html (16)
- After-commit hooks must be idempotent; the transaction has committed when a hook throws, so a caller retry repeats the money change unless it is idempotent — https://cwe.mitre.org/data/definitions/841.html (CWE 5.0)
- A function that must run inside a transaction checks for one and throws otherwise (as `emitCustomerStateChanged` does) — https://cwe.mitre.org/data/definitions/841.html (CWE 5.0)

### Race conditions (CWE-362)

- Treat each money row (payment intent, invoice, refund, credit balance, subscription) as a shared resource; every read-decide-write on it needs exclusive access for the whole sequence — https://cwe.mitre.org/data/definitions/362.html (CWE 5.0)
- Use atomic operations for counters and balances (`SET x = x + $1`), never `read → x + n → write` in JS — https://cwe.mitre.org/data/definitions/362.html (CWE 5.0)
- Do not hand-roll double-checked locking ("check, then lock, then skip the re-check"); always re-check after the lock — https://cwe.mitre.org/data/definitions/362.html (CWE 5.0)
- A Redis or in-process mutex is not a substitute for a database lock or constraint on a Postgres row; the database row is the shared resource — https://cwe.mitre.org/data/definitions/362.html (CWE 5.0)
- Every money race has a test that runs the two operations concurrently against Postgres and asserts the final row state and ledger totals — https://cwe.mitre.org/data/definitions/362.html (CWE 5.0)

### Time-of-check to time-of-use (CWE-367)

- Take the row lock before checking status, amount or remaining balance, then check, then write, all in one transaction — https://cwe.mitre.org/data/definitions/367.html (CWE 5.0)
- Prefer no separate check: fold the condition into the write (`UPDATE … WHERE status = 'X'`, a unique or check constraint) and branch on the affected-row count or constraint error — https://cwe.mitre.org/data/definitions/367.html (CWE 5.0)
- Re-read the row after acquiring the lock; under Read Committed the next statement sees changes committed while the lock was awaited — https://www.postgresql.org/docs/16/transaction-iso.html (16)
- Refund and credit limits ("refunded so far + this refund ≤ paid") are computed after locking the parent payment intent or balance, not before — https://cwe.mitre.org/data/definitions/367.html (CWE 5.0)

### Workflow enforcement (CWE-841)

- Every status change on a payment intent, refund, invoice or subscription goes through a guarded transition (`from` state checked in the same write); reject any transition the state machine does not list — https://cwe.mitre.org/data/definitions/841.html (CWE 5.0)
- Required steps cannot be skipped: no settle without a matching provider confirmation, no refund without a succeeded payment, no invoice `paid` without recorded payment — https://cwe.mitre.org/data/definitions/841.html (CWE 5.0)
- Out-of-order provider callbacks (a late failure after success, a duplicate success) leave terminal states unchanged and are recorded, not applied — https://cwe.mitre.org/data/definitions/841.html (CWE 5.0)
- Steps with a deadline (STK prompt expiry, idempotency `lockedUntil`, approval expiry) are checked against the clock at the moment of the write — https://cwe.mitre.org/data/definitions/841.html (CWE 5.0)

### Errors

- Throw `ApiError(message, CODE, status, context?)` for every failure a client should see; anything else becomes a 500 `INTERNAL_SERVER_ERROR` envelope — repo rule, see Project decisions (`packages/senly/src/api/index.ts:929-972`)
- Error codes are UPPER_SNAKE_CASE; `defineErrorCodes` rejects other keys at type level — repo rule, see Project decisions (`packages/errors/src/types/error-codes.ts`)
- Reuse an existing code when one fits (`INVALID_STATUS_TRANSITION`, `PAYMENT_INTENT_ALREADY_*`, `INVALID_AMOUNT`) before inventing a new one — repo rule, see Project decisions (`packages/errors/src/base-error-codes.ts`)
- A code that tells an agent to retry, wait or ask the customer gets an entry in `API_ERROR_GUIDANCE` with `action` and `agent` — repo rule, see Project decisions (`packages/errors/src/api-error-agent.ts:176`)
- Guidance and registry text is third person with full sentences; `tests/agent-guidance.test.ts` enforces it — repo rule, see Project decisions (`packages/errors/tests/agent-guidance.test.ts:43-53`)
- Map database errors to `ApiError` by constraint name (`violatesConstraint(error, "<constraint>")`), never by message wording alone — https://www.postgresql.org/docs/16/protocol-error-fields.html (16)
- Never put secrets, raw provider payloads or full phone numbers in `ApiError.context`; it is serialised to the client — repo rule, see Project decisions (`packages/senly/src/api/index.ts:401-425`)

## Project decisions

- TypeScript settings for every package come from `tsconfig.base.json`: `strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `esModuleInterop`, `skipLibCheck`, `target`/`module` `esnext`, `moduleResolution: bundler`, `types: ["node", "bun"]`, `customConditions: ["dev-source"]`, `exactOptionalPropertyTypes: false`. `packages/senly/tsconfig.json` adds only `paths` (`@/core/*`, `@/*` → `./src/*`). Typecheck is `tsc --build --force` (root `package.json:34`).
- Bun is the package manager (`bun@1.4.3`) and bundler (`bun build --target node --format esm`, `packages/senly/package.json` scripts). Node ≥ 24 runs the library and the tests (`vitest run`). `packages/senly/src` has no `Bun.*` calls.
- `runWithTransaction(adapter, fn, options?)` is the only transaction entry point for domain code — `packages/senly/src/context/transaction.ts`:
  - stores `{ adapter: trx, pendingHooks, inTransaction: true, withoutTransaction }` in an AsyncLocalStorage held on the Senly global;
  - joins an outer transaction by calling `fn()` directly, or inside a savepoint with `nested: "savepoint"`;
  - retries the whole callback up to 5 times on `40P01` or `ER_LOCK_DEADLOCK` found anywhere in the `cause` chain; `40001` is not retried;
  - runs `pendingHooks` after commit, in order; a hook error reaches the caller after the commit;
  - throws `DATABASE_TRANSACTIONS_REQUIRED` (`context.missing: "async_local_storage"`) when AsyncLocalStorage cannot be loaded; there is no single-slot polyfill;
  - with `requireTransaction: true`, throws `DATABASE_TRANSACTIONS_REQUIRED` (`context.missing: "adapter_transactions"`) before `fn` runs when the adapter has no transaction support or the outer scope runs without one. Payment settlement, refunds, ledger postings, subscription period invoices (renewal, trial end, immediate cancel, resume that restarts the period), invoice finalize, pay, void and mark-uncollectible, invoice item create, update and delete, a dunning subscription moving to UNPAID, an auto-charge refused above the M-PESA limit, an INCOMPLETE subscription expiring, and meter credit grants and consumption pass it; other paths run without a transaction on such an adapter.
- Subscription entry points refuse before their first write (state version bump, status change) when the change can void, close or invoice: cancel route and cancel job when the subscription is INCOMPLETE, or the cancel is immediate and the subscription is not TRIALING; the scheduled-cancel end; pause with `pause_behavior` VOID or MARK_UNCOLLECTIBLE; and the resume route and resume job when the period has ended and no period-end cancel is set.
- `requireDatabaseTransaction(adapter)` throws the same error at a point inside a function, before its first write: when only some inputs lead to money work (immediate cancel, period-restarting resume), and at the start of `voidInvoice` and `markUncollectible` in the internal adapter, as a last resort behind the entry points — `packages/senly/src/context/transaction.ts`.
- `queueAfterTransactionHook(hook)` defers to commit inside a transaction and runs at once outside one — `packages/senly/src/context/transaction.ts`.
- `atomicStateChange` wraps a change and its event row in one `runWithTransaction` and forwards the change's `requireTransaction` — `packages/senly/src/atom/atomic-state-change.ts`.
- `transaction.ts` and the request-state stores load AsyncLocalStorage from `hooks/index.ts`, which tries `node:async_hooks`, then `globalThis.AsyncLocalStorage`, and otherwise warns and rejects.
- An adapter has no transaction support when its `adapterConfig.transaction` is not a function: the Kysely adapter with `transaction: false` (`packages/senly/src/db/adapters/kysely-adapter/kysely-adapter.ts`), a custom `createAdapterFactory` adapter without `transaction`, and the Drizzle adapter over a client with no `transaction` method (`packages/senly/src/db/adapters/drizzle-adapter/adapter.ts`). `createAdapterFactory` then calls `cb(adapter)` directly.
- `ApiError` (`packages/errors/src/index.ts:145-170`) carries `errorCode: string`, `statusCode`, optional `context`, `requestId`, `timestamp`, `headers`, `guidance`. `isApiError` (`:172-178`) also accepts any `Error` with string `errorCode` and numeric `statusCode`.
- The HTTP envelope is `{ error: { type, code, status, message, param?, location?, errors?, request_id, timestamp, context?, action?, agent? } }`, built by `serializeApiError` (`packages/senly/src/api/index.ts:401-425`). Guidance comes from `apiError.guidance` or `guidanceForErrorCode(code)` (`packages/errors/src/index.ts:120-129`).
- `@senly/errors` has three registries: `SENLY_BASE_ERROR_CODES` (`packages/errors/src/base-error-codes.ts:2`, code → message), `API_ERROR_GUIDANCE` (`packages/errors/src/api-error-agent.ts:176`, code → `{ action, agent }`) and the provider registry `ERROR_REGISTRY = { DARAJA: … }` (`packages/errors/src/constants/index.ts:5`, lowercase Daraja codes with `type`, `statusCode`, `customerMessage`, `action`, `agent`).
- Domain codes are usually thrown inline: a scan of `new ApiError(…, "CODE"` in `packages/senly/src` finds 164 distinct codes, 32 of them in `SENLY_BASE_ERROR_CODES` and 15 keys in `API_ERROR_GUIDANCE`. Example: `throw new ApiError(\`Price '…' not found\`, "PRICE_NOT_FOUND", 404)` (`packages/senly/src/db/adapters/internal-adapter.ts:2626-2630`).
- Constraint errors are classified by `isUniqueConstraintViolation` and `violatesConstraint` in `packages/senly/src/idempotency/index.ts:93-109`; they match the `constraint` field first and fall back to message text.

## Conflicts

- **Brief vs repo: "@senly/errors registry".** The brief describes error handling through the `@senly/errors` registry. In the code, `ApiError.errorCode` is a plain `string` and nothing checks it against a registry; 131 of 164 thrown codes are in neither `SENLY_BASE_ERROR_CODES` nor `API_ERROR_GUIDANCE`. Rules above follow the repo (inline codes allowed, guidance required only for actionable codes). Whether new billing codes must be added to `SENLY_BASE_ERROR_CODES` is left to the owner.
- **Brief vs repo: "Bun runtime".** The brief asks for Bun runtime notes. The repo uses Bun to install and bundle, but the library and the tests run on Node ≥ 24 (`engines`, `--target node`, Vitest's node shebang). AsyncLocalStorage rules therefore follow the Node v24 docs; the Bun limits are listed for apps that run Senly under Bun.
- **PostgreSQL retry guidance vs `runWithTransaction`.** The manual says to retry `40001` unconditionally and that retrying `40P01` "may also be advisable" (https://www.postgresql.org/docs/16/mvcc-serialization-failure-handling.html). The helper retries only deadlocks. This is consistent while every transaction stays at Read Committed, where `40001` does not occur; it stops being consistent the moment a caller raises the isolation level.
- **CWE-362 mitigations vs database code.** CWE-362's listed mitigations are thread-level (mutexes, atomic variables, `volatile`). For rows in Postgres the matching mechanisms are row locks, conditional updates and constraints from the PostgreSQL manual; rules above use the manual for the mechanism and CWE-362 for the requirement.
