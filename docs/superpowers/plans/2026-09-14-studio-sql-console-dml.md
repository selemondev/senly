# Studio SQL Console DML Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The console runs `INSERT`/`UPDATE`/`DELETE` after a per-document confirmation — single-use token bound to the document text and the schema hash, per-statement autocommit, per-statement journal, drift-refused writes.

**Architecture:** A two-step protocol on the existing `/database/query` route: a document containing DML returns `409 confirmation_required` with a preview and a token; the resubmission carries the token and executes each write statement alone (no explicit transaction), reads still inside the existing read-only transaction. The classifier gains a DML kind and target tables so the preview is parsed, never executed. The schema snapshot gains an md5 hash the token is bound to, which is the drift guard the parent spec promised and never shipped.

**Tech Stack:** TypeScript, zod, node:crypto (sha256/md5), pg, Base UI Dialog, vitest.

**Spec:** `docs/superpowers/specs/2026-09-14-studio-sql-console-dml-design.md`

## Global Constraints

- Tabs, 80 columns. Comments say why, never what. `bunx oxfmt` after every edit (the pre-commit hook is repo-wide).
- `Buffer` is banned at error level in `packages/**/src/**` — `Uint8Array`/`node:crypto` hashes return hex strings via `createHash(...).digest("hex")`, which is fine.
- `vitest` does not type-check: `bunx tsc -p packages/studio/tsconfig.json --noEmit` (src) and `-p packages/studio/tsconfig.tests.json --noEmit` (tests); for `ui/src`+`ui/tests` use `bunx tsc -p packages/studio/ui/tsconfig.json --noEmit`. Do NOT use `bun run typecheck:test` (~500 pre-existing errors).
- `oxlint` error count for `packages/studio` must stay 0.
- Docker-gated real-Postgres tests: `printf 'cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/database-lane.test.ts\n' > /tmp/x.sh && newgrp docker < /tmp/x.sh`. Tell `Main` before/after Docker runs. A skipped suite is not a pass.
- The git index is shared: message `Main` on `hub` for "index granted" before every commit; confirm `git show --stat HEAD` holds only your files; never run `stash`/`reset`/`checkout`/`restore`.
- `.superpowers/**` is gitignored.
- The read fence (`OWN_TRANSACTION_COLUMN`, `inheritedTransaction`) runs before anything else in every new code path — a write must never ride the app's transaction.

---

### Task 1: Contract — write kinds, preview, token, new codes

**Files:**

- Modify: `packages/studio/src/lanes/database/contract.ts`
- Test: `packages/studio/tests/database-run.test.ts` (schema round-trips only)

**Interfaces (produced, consumed by Tasks 3-7):**

```ts
export const writeKindSchema = z.enum(["insert", "update", "delete"]);
export type WriteKind = z.infer<typeof writeKindSchema>;

export const writePreviewStatementSchema = z.object({
	index: z.number().int().nonnegative(), // matches statementLocationSchema
	kind: writeKindSchema,
	tables: z.array(z.string()).min(1), // parsed targets, unquoted, lowercase
	sql: z.string(),
});
export type WritePreviewStatement = z.infer<typeof writePreviewStatementSchema>;

export const writePreviewSchema = z.object({
	statements: z.array(writePreviewStatementSchema).min(1),
	token: z.string().min(16).max(64),
	expiresAt: z.number().int().positive(), // epoch ms
});
export type WritePreview = z.infer<typeof writePreviewSchema>;
```

- `runQueryRequestSchema` (find it at contract.ts:~225) gains `confirmationToken: z.string().min(16).max(64).optional()`.
- `statementKindSchema` becomes `z.enum(["rows", "explain", "empty", "write"])`; `statementResultSchema` gains `write: z.object({ kind: writeKindSchema, tables: z.array(z.string()), applied: z.number().int().nonnegative() }).optional()` — present iff `kind === "write"`; `applied` is the command tag's count (rows RETURNED are ordinary `rows`).
- `databaseErrorCodeSchema` gains `"confirmation_required" | "confirmation_expired" | "schema_drift" | "read_only_connector"`. Extend the enum's doc comment: one line per code, same voice as the existing entries, and **correct the `write_statement` line** — it is now "not DML" (DDL, transaction control, locking reads, `SELECT … INTO`), not "the console runs SELECT and EXPLAIN only".
- `databaseErrorSchema` gains `preview: writePreviewSchema.optional()` — present iff code is `confirmation_required`.

- [ ] Add the schemas/types above; run `bunx tsc -p packages/studio/tsconfig.json --noEmit` (expect errors only in run.ts until Task 4 — if so, note it and keep the commit to contract.ts + tests; Task 4 lands the consumer).
- [ ] Round-trip tests: a `confirmation_required` error with a preview parses; a `write` statement result with `applied` parses; a plain read result still parses unchanged.
- [ ] Commit: `feat(studio): contract for the console's confirmed writes`

### Task 2: Classifier — DML kind and target tables

**Files:**

- Modify: `packages/studio/src/lanes/database/run.ts` (beside `classifyStatement`)
- Test: `packages/studio/tests/database-run.test.ts`

**Interfaces:**

- Consumes: `writeKindSchema` (Task 1).
- Produces: `export const dmlInfo = (sql: string): { kind: WriteKind; tables: string[] } | null` — null when the statement is not DML. Uses the existing tokenizer (`nextToken`), not regex over raw text. Handles: `insert into t`, `insert into s.t`, `update t set`, `delete from t`, `with … as (…) insert into t` (main statement wins), `on conflict` (target unchanged), `insert into t (a, b)` (column list is not a table). Identifier unquoting follows the tokenizer's existing rules; a quoted identifier keeps its raw text minus quotes.

- [ ] Table-driven cases: the five shapes above, plus `UPDATE only c SET` (postgres `UPDATE ONLY`), `DELETE FROM ONLY t`, uppercase/lowercase/mixed, and three non-DML (`create table`, `select`, `truncate`) returning null. Reuse the file's existing fake-driver test conventions.
- [ ] `classifyStatement` is NOT changed here: a DML statement still classifies `write` (Task 4 decides execution). Pin that with one assertion so the split is deliberate.
- [ ] Commit: `feat(studio): parse a dml statement's kind and targets`

### Task 3: Lane — the confirmation handshake

**Files:**

- Modify: `packages/studio/src/lanes/database/run.ts`
- Test: `packages/studio/tests/database-run.test.ts`

**Interfaces:**

- Consumes: Task 1 schemas, Task 2 `dmlInfo`.
- Produces: `export const CONFIRMATION_TTL_MS = 300_000;` and, on the lane's existing state object (where the run map lives), `confirmations: Map<string, { sql: string; schemaHash: string; expiresAt: number }>` with `createConfirmation(state, sql, schemaHash): WritePreview` and `takeConfirmation(state, token, sql, schemaHash): "ok" | "expired" | "drift" | "mismatch"` — `take` deletes the entry either way (single-use, including on failure).
- Token: `crypto.randomUUID().replaceAll("-", "")` (32 hex). Binding: `createHash("sha256").update(sql).digest("hex")` compared on take — an edited document is a mismatch, which surfaces as a fresh `confirmation_required` (the lane re-previews rather than erroring).
- In `runConsole`'s current `write_statement` refusal site: if every write-classified statement has non-null `dmlInfo` AND the lane's `options.readOnly !== true`, return `confirmation_required` with the preview when no token; validate the token when present. If `options.readOnly === true`, return `read_only_connector`. Any write-classified statement with null `dmlInfo` keeps today's `write_statement` refusal — that is the DDL path, unchanged. Check how the lane learns readOnly: read `packages/studio/src/server/connector.ts` for what it passes when constructing the lane; if the flag does not reach the lane, thread it through the existing options object and say so in the report.
- Expiry sweep: drop entries older than the TTL when creating a new one (bounded map).

- [ ] Fake-driver tests: no-token document with one UPDATE → `confirmation_required`, preview lists kind/tables/index, nothing was sent to the driver; token consumed → second take with the same token is `mismatch` (fresh preview); edited document → mismatch; expired (inject `expiresAt` in the past) → `confirmation_expired`; readOnly lane → `read_only_connector`; DDL document → `write_statement` as today.
- [ ] Commit: `feat(studio): confirm a console write document before it runs`

### Task 4: Lane — executing confirmed writes

**Files:**

- Modify: `packages/studio/src/lanes/database/run.ts`, `packages/studio/src/lanes/database/executor.ts` (only if a non-transactional statement helper is missing — `session` exists; do not add a new executor if `session` suffices)
- Test: `packages/studio/tests/database-run.test.ts`

**Interfaces:**

- Consumes: Task 3's `takeConfirmation`, the existing `session`, `STATEMENT_TIMEOUT_MS`, `ByteLedger`, `encodeRow`, run map + AbortController.
- Produces: the confirmed path in `runConsole`: fence probe first (unchanged, before anything); reads of the document run in the existing read-only transaction as today; then each write statement alone through `session` with NO `begin` — `set local statement_timeout` cannot apply outside a transaction, so set it per statement via `set statement_timeout` followed by `reset statement_timeout` in a `finally`, or verify the driver applies `.option()`/query-level timeout, and document which in a comment. Capture the command tag's affected count from the driver result; `RETURNING` rows flow through the encoder and the same run ledger.
- Per-statement outcomes: statement 3 of 5 failing stops the document there with `query_failed` naming the statement (existing message machinery), statements 1-2 already applied and present in the results; the error response carries the partial `statements` array (extend the error payload the way `cancelled` already does — read how it returns partials and match it).
- Cancel between statements: check `signal.aborted` before each write statement; a cancel after statement 2 returns the `cancelled` code with the partial array naming where it stopped.

- [ ] Fake-driver tests: confirmed 2-write document applies both in order, no `begin` in the sent statements; failure on the second leaves the first applied and the error names statement 2; cancel between writes returns partials; `RETURNING` rows are budgeted (a wide RETURNING trips `truncatedBy: "bytes"` as reads do).
- [ ] `bunx tsc` both programs; Task 1's forward references now resolve.
- [ ] Commit: `feat(studio): run each confirmed write statement alone`

### Task 5: schemaHash — the drift guard

**Files:**

- Modify: `packages/studio/src/lanes/database/index.ts` (snapshot cache), `packages/studio/src/lanes/database/contract.ts` (schema response gains `schemaHash: z.string().length(32)`), `packages/studio/src/lanes/database/run.ts` (bind + check)
- Test: `packages/studio/tests/database-run.test.ts`, `packages/studio/tests/database-routes.test.ts`

**Interfaces:**

- Produces: the snapshot cache carries `schemaHash = createHash("md5").update(canonicalJson).digest("hex")` where `canonicalJson` is `JSON.stringify(snapshot)` with stable key order (the snapshot builder already emits stable shapes — assert stability with one test that two builds hash equal). The schema response wire gains the field; the UI reads it (Task 7).
- `createConfirmation` (Task 3) stores the hash; `takeConfirmation` compares against the CURRENT hash → `"drift"` → `schema_drift` error, nothing executed.

- [ ] Tests: hash is stable across two snapshot builds; token issued under hash A, hash moves to B (mutate the cached snapshot in the test), confirm → `schema_drift` with zero driver sends; the schema route response includes `schemaHash`.
- [ ] Commit: `feat(studio): refuse a confirmed write when the schema moved`

### Task 6: Connector — route, journal, readOnly

**Files:**

- Modify: `packages/studio/src/server/connector.ts`
- Test: `packages/studio/tests/database-routes.test.ts`

**Interfaces:**

- Consumes: Tasks 1-5.
- The `/database/query` handler passes `confirmationToken` through to the lane (read how the body is parsed today and extend it). The journal record for a run gains `writeCount` (0 for reads) and, for a confirmed run that ends abandoned mid-document, `applied` — the count already applied when the response died. Read the journal's existing shape (`packages/studio/src/server/journal.ts`) and extend minimally; the 499-on-close latch from `a8cfc8a` must keep working unchanged (its test asserts one line per run — keep that green).

- [ ] Route tests: token round-trips to the lane; a confirmed write run's journal line carries `writeCount > 0`; an abandoned confirmed run journals 499 with `applied` set to the partial count; a read run's line is byte-identical to today's (pin it).
- [ ] Commit: `feat(studio): journal a confirmed write run and its progress`

### Task 7: UI — the confirm sheet, history marks, new error copy

**Files:**

- Modify: `packages/studio/ui/src/lib/database-client.ts` (types + `confirmationToken` param), `packages/studio/ui/src/lib/domain-errors.ts` or `packages/studio/ui/src/routes/database/errors.tsx` (copy for the four codes — find where `CONNECTOR_COPY`/lane copy lives), `packages/studio/ui/src/routes/database/console/index.tsx` (sheet state, resubmit), `packages/studio/ui/src/routes/database/console/confirm.css` (new), `packages/studio/ui/src/routes/database/console/history.ts` (write marks), `packages/studio/ui/tests/console-results.test.tsx` + `sql-history.test.ts`
- Create: `packages/studio/ui/src/routes/database/console/confirm.tsx` — the sheet

**Interfaces:**

- Consumes: Task 1's `WritePreview` on the error, Task 5's `schemaHash` from the schema query.
- The sheet: Base UI `Dialog.Portal`/`Dialog.Popup` (copy the save dialog's pattern in `pickers.tsx`), listing each preview statement — kind badge, target tables, monospaced sql (the existing `JsonCode` token colours if trivially reusable, else plain `--senly-code-*` classes), a destructive confirm button (`variant="destructive"` filled — this IS the irreversible confirm), and `Esc` closes without running (the existing overlay guard stands down for dialogs — verify by measurement, not assumption).
- Flow: a `confirmation_required` rejection opens the sheet and does NOT enter the error panel; confirming re-`mutate`s with the token and the SAME sql text; a `schema_drift` rejection closes the sheet and surfaces "The schema changed since the preview — reload the schema, then run it again."; `confirmation_expired` re-previews (the next Run click re-issues).
- History: an entry from a write run shows the kinds/tables (`update customers`), stored via the existing `historyFailureCode`/`historyMeta` vocabulary — read `895c973`'s shape and extend, do not fork it.
- The pending-state deferral (`pending.ts`) applies to the resubmission unchanged.

- [ ] Tests: preview renders kind/tables/sql verbatim; confirm calls the client with the token; `Esc`/dismiss sends nothing; drift copy is exact; a write history entry carries `update customers`-shaped meta and survives a store reload.
- [ ] Browser verification per the house rule (drive it, measure it): see Task 8's gate — do a local pass anyway for your own iteration.
- [ ] Commit: `feat(studio): confirm a console write before it runs`

### Task 8: Real-Postgres pins, spec As-built, gate

**Files:**

- Test: `packages/studio/tests/database-lane.test.ts` (extend, following `89c7003`'s real-pg patterns)
- Modify: `docs/superpowers/specs/2026-09-14-studio-sql-console-dml-design.md` (Status → Implemented, As-built corrections), `docs/superpowers/specs/2026-09-08-senly-studio-design.md` (console As-built block: DML no longer "not built"; roadmap line), this plan's checkboxes

- [ ] Real-pg: a confirmed `update customers set … where id = … returning *` changes exactly that row and returns it; a two-write document whose second fails leaves the first applied (assert by select); cancel between two `pg_sleep`-free writes returns partials; drift fires when the snapshot is mutated between preview and confirm; a `write` with no `begin` visible in `pg_stat_activity` is NOT asserted (flaky) — assert instead via the fake-driver ordering test from Task 4.
- [ ] Gate (Docker): full `bun run test` three times, 0 skipped; `bun run check-types`; `oxlint` 0 errors; `oxfmt --check` clean.
- [ ] Browser gate per the house rule, both themes: sheet opens on a write document, lists the statements, confirm applies and history marks it, `Esc` runs nothing, drift copy on a forced hash change, read-only connector shows `read_only_connector` copy. DOM-measured evidence, verbatim strings, screenshots.
- [ ] Commit: `test(studio): pin the console's confirmed writes against real postgres`, then `docs(studio): record the dml phase as built`
