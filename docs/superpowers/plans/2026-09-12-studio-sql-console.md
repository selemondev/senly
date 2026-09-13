# Studio SQL Console Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Phase 8 — a developer can write SQL against their own instance in Studio, run it, read the results in the same grid the explorer uses, see the plan as a tree, keep a history of what they ran, and export what came back. Every statement runs inside the read-only fence the explorer already trusts.

**Architecture:** The database lane gains its first arbitrary-SQL entry point. A pure splitter divides the editor's text into statements and classifies each one; anything that writes is refused before it reaches the driver. A new `session` capability on `SqlExecutor` pins one connection so a run's statements share a single `begin read only` transaction, records its backend pid, and lets a second connection cancel it with `pg_cancel_backend`. The browser gets a CodeMirror 6 editor whose completion is fed from the introspection snapshot the lane already serves, and a results panel that reuses `DataGrid` and `CellValueView` so console output and explorer rows are byte-identical in shape. History, saved queries and the editor draft live in `localStorage`, keyed per instance rather than per pairing.

**Tech Stack:** TypeScript, zod, CodeMirror 6 (`@codemirror/lang-sql`, `@codemirror/autocomplete`), React 19, TanStack Query + Router + Virtual, vitest, Docker (`postgres:16-alpine`) for the real-database tests.

**Spec:** `docs/superpowers/specs/2026-09-08-senly-studio-design.md` — the `### SQL console & database explorer` section, lines 563-607.

**Reference:** [data-peek](https://github.com/Rohithgilla12/data-peek), the experience bar the spec names at line 572. MIT, `Copyright (c) 2024 Rohith Gilla` (`LICENSE.md:1-3`; the commercial clause in that file binds pre-built binaries, not source — its `package.json` says `ISC`, a contradiction, and both are permissive). Every lifted function carries a comment naming the source file and that copyright line.

## As-built corrections (2026-09-13)

This plan is the record of what was _asked for_, and it is left standing as
that. Six statements below it are nonetheless wrong about the code that
shipped: four are places where the implementer departed from the brief and was
right to — one of those a code block that could not have passed the tests this
phase ended up pinning — and two were simply false when they were written.
They are corrected here rather than edited away in place, so that the
departure stays visible as a departure — a task brief silently rewritten to
match its output would read as though the plan had been followed exactly, and
the next reader would lose the reason the code won. Where a statement below
contradicts a task brief further down, this section is the accurate one.

| Plan says                                                                                                                                                              | Shipped code                                                                                                                                                                | Why the code won                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `encodeCell`'s `Buffer.from` base64 "moves verbatim" because oxlint does not flag it (Server-slice note 1; Task 2's "moving `read.ts:168-205` verbatim")               | `cells.ts` base64s through a chunked `Uint8Array` + `btoa` (`toBase64`, 8 KiB chunks)                                                                                       | The repo's `oxlint.config.ts` bans `Buffer` under `packages/**/src` at error level, which this plan's own Decision 3 records, and that decision already said the extraction would use `Uint8Array`. "Moves verbatim" contradicted both; moving the call would have carried a banned global into a new file. Chunking exists because `String.fromCharCode(...bytes)` blows the argument limit on a large `bytea`.                                                                                        |
| Tasks 7, 8 and 9 append to `console/console.css` under a `/* Tasks 7-9 append below */` marker                                                                         | Three co-located files: `console/results.css`, `console/explain-tree.css`, `console/export-menu.css`. `console.css` keeps only the page shell, and carries no append marker | One 400-line stylesheet appended to by three tasks is a merge conflict per task and gives no clue which rules belong to which component. Each stylesheet now sits beside the component that imports it, which is the convention the rest of `ui/src` already follows.                                                                                                                                                                                                                                   |
| `uniqueColumnNames` is produced by `console/results-view.ts` (Task 7's Interfaces, and Task 9's consumes list)                                                         | `console/columns.ts`, which exports nothing else; `results-view.ts` (`consoleGridColumns`) and `export.ts` (`toCsv`, `toTsv`, `toJson`) both import it from there           | The grid and all three export formats have to agree on one header row. Exporting it from `results-view.ts` would have made the export path import the results view — a module it otherwise shares nothing with — so the shared definition got a module of its own.                                                                                                                                                                                                                                      |
| `uniqueColumnNames` tracks taken names in a `Record<string, true>` (Task 7's code block)                                                                               | A `Set<string>` (`taken`, in `columns.ts`)                                                                                                                                  | On a plain object, `select 1 as "__proto__"` writes through the inherited setter, so the name never reads back as taken and the function hands out exactly the collision it exists to stop. This phase's tests pin that case (`sql-export.test.ts`, "numbers a repeated \_\_proto\_\_"), and the `Record` version cannot pass them.                                                                                                                                                                     |
| "`\r` … never lands inside `sql`" (the splitter's CRLF note)                                                                                                           | Interior CR survives: `splitStatements("select\r\n1")` returns `"select\r\n1"`                                                                                              | Nothing departed here — the sentence was false when written. A statement is one `sql.slice(start, end)` of the original document, so only boundary whitespace is trimmed. Corrected in place in that section; the plan's `isSpace` code block, which lists `\r`, was always right.                                                                                                                                                                                                                      |
| "A driver message never crosses the wire… the caller gets a fixed sentence — the discipline `lanes/database/errors.ts` already applies to reads." (Global Constraints) | `toDatabaseError` (`lanes/database/errors.ts`) puts the driver's **first message line** on the wire — `raw.split("\n")[0]` — and drops everything after the first newline   | The database lane never had the fixed-sentence discipline this constraint credits it with; that is the _domain_ lane's rule. The console kept the primary line deliberately: `cannot execute INSERT in a read-only transaction`, or a syntax error's own wording, is what makes the failure actionable for a caller who wrote the SQL. `DETAIL`, `HINT`, position markers and stacks are what get stripped. The spec's design section now states this per-lane policy in full; read it there, not here. |

One further difference is not an error in this plan but an addition after it.
The Global Constraints below say the fence is `begin read only` in Postgres,
which is what was asked for and what Task 2 built. Security review then found
it insufficient on its own: the pool belongs to the developer's application,
so a connection can arrive already inside a transaction the lane did not
open, where `begin read only` nests — Postgres warns and applies nothing —
and the closing `commit` would end the app's transaction. Every path that
opens a transaction now probes `transaction_timestamp() =
statement_timestamp()` before `begin` and refuses an inherited connection
without writing to it (`lanes/database/executor.ts`,
`OWN_TRANSACTION_COLUMN` and `inheritedTransaction`; commit `89c7003`). The
spec's As-built block carries the full reasoning, including the two checks
that were tried and disproved against real Postgres.

## Global Constraints

- **Read-only this phase.** The console runs `SELECT` and `EXPLAIN`. The fence is `begin read only` in Postgres (`packages/studio/src/lanes/database/executor.ts:131-161`), not keyword matching — the classifier exists so the refusal message can name the statement, and it is never the security boundary. DML and DDL are a named follow-up phase with their own spec; the spec's "DML allowed with per-statement confirmation" (`:589`) is deliberately deferred.
- **CodeMirror 6, not Monaco.** The spec names Monaco at `:588`. Studio's shell is a browser bundle that boots in under two seconds; Monaco costs ~3MB plus worker plumbing through the connector's static mount. This overrides `docs/superpowers/plans/2026-09-11-studio-code-colour.md`'s "no syntax-highlighting dependency" rule, and Task 12 amends that plan with the reason rather than leaving the two documents in conflict.
- **One colour vocabulary.** SQL highlighting reads the same `--senly-code-*` tokens JSON already uses. A second palette is prohibited; the token layer moves to `components/code-palette.css` so both surfaces import one file. Any colour clears 4.5:1 against its surface in both themes.
- **A driver message never crosses the wire.** It goes to the connector's own output and the caller gets a fixed sentence — the discipline `lanes/database/errors.ts` already applies to reads, extended to the three new codes.
- **Wire errors stay one code, one status.** The lane's vocabulary gains `too_many_statements` (400), `write_statement` (403) and `cancelled` (499).
- **The console works on a read-only connector.** `--read-only` refuses writes; the console only reads, so it stays enabled. Nobody should "helpfully" disable it.
- **Cells encode through one encoder.** `encodeCell` moves out of `read.ts` into `lanes/database/cells.ts` so console results and explorer rows cannot drift.
- **History is keyed per instance, not per pairing.** The connector rotates its token every run and binds anywhere in 4983-4993, so a pairing-derived key would empty a developer's history on every restart — the most common event in a dev session. The key is `${environment}:${appName}` from the handshake.
- Tests run from `packages/studio` with `bunx vitest run --config ../../vitest.config.ts tests` (the same command covers `ui/tests`). Docker-gated blocks must actually run: pipe stdin through `newgrp docker`, because a skipped suite is not a pass.
- `bunx oxfmt` and `bunx oxlint src` clean before each commit. Tabs, 80 columns, comments say why and never what. Commits are atomic and conventional, scoped `(studio)`.
- `contract.ts`, `errors.ts`, `executor.ts`, `connector.ts`, `router.tsx` and `console/console.css` are each edited by more than one task. Line numbers are HEAD of 2026-09-12: re-read the file and anchor on the named construct before editing.

## Decisions taken before drafting

Six findings changed this plan's shape. They are recorded here because an implementer who hits one mid-task will otherwise assume the plan is wrong.

**1. The executor cannot cancel, and could not run a multi-statement session.** `SqlExecutor` is `{ dialect, query(text, params), close? }` (`executor.ts:21-25`), and `query` wraps exactly one statement in its own transaction while never exposing the connection. There is no backend pid to cancel, and `client.release()` does not kill a running query. Task 2 adds a `session` capability alongside `query`. Cancellation uses `pg_cancel_backend` from a second connection, not data-peek's approach of destroying the client — that works in Electron against a dedicated pool, but here the pool belongs to the user's application and dropping a connection out from under it is not ours to do.

**2. A cancel and a timeout are the same SQLSTATE.** Both raise `57014`, which `errors.ts` already maps to the timeout code. The lane discriminates on its own `runId → pid` map, so a reader who pressed cancel is told they cancelled rather than told the query was too slow.

**3. `encodeCell` cannot live in the contract.** It is private to `read.ts:174-202` and uses `Buffer.from`, while `contract.ts` is imported by the browser and is deliberately free of node APIs (`contract.ts:1-11`). Hence `cells.ts`. (`Buffer` is banned in `packages/**/src` by lint, so the extraction uses `Uint8Array`.)

**4. EXPLAIN rides the existing wire shape.** `statementResultSchema` has no field for a plan, and `parseExplainJson` is server-only while `explainNodeSchema` is browser-safe. Rather than widen the contract, `kind: "explain"` emits `columns: ["plan"]` and `rows: [[nodes]]` — one row, one cell holding the `ExplainNode[]`. The browser validates that cell with `explainNodeSchema.array().safeParse` at the boundary and falls back to rendering the raw JSON when validation fails.

**5. The command palette already exists.** `packages/studio/ui/src/shell/command-palette.tsx` plus `shell/action-registry.tsx` are live and fed by `root-layout.tsx`. This phase contributes three actions to that registry and adds two dialogs as pickers. A run trail is data, not commands — fifty history rows contributed as palette actions would drown it.

**6. `DataGrid` cannot be given an inert sort control.** `cycleSort` (`data-grid.tsx:300-313`) fires `onSortChange` on every header click and the header renders the affordance unconditionally, so the console either honours a sort or ships a lying control. It sorts the materialised page client-side (at most `QUERY_ROWS_MAX` rows) and the cap notice says that sorting a capped result reorders only the rows on screen.

## Task map

| Task | Deliverable                                                 | Depends on |
| ---- | ----------------------------------------------------------- | ---------- |
| 1    | Wire contract, statement splitting and classification       | —          |
| 2    | The read-only query runner and the executor `session`       | 1          |
| 3    | EXPLAIN JSON → `ExplainNode[]`                              | 1          |
| 4    | The query and cancel routes, the lane, the journal decision | 1, 2, 3    |
| 5    | The CodeMirror SQL editor                                   | 1          |
| 6    | The console route, the run, the page shell                  | 4, 5       |
| 7    | The results panel                                           | 4, 6       |
| 8    | EXPLAIN ANALYZE as a tree                                   | 3, 7       |
| 9    | Export                                                      | 7          |
| 10   | Query history in `localStorage`, per instance               | 6          |
| 11   | Saved queries and the palette entries                       | 10         |
| 12   | Verification and the documentation this phase owes          | all        |

Tasks 1→2→4 and 5→6→7 are the two spines. Task 3 is independent of Task 2 and can run beside it; Tasks 8 and 9 are independent of each other once 7 lands; Tasks 10 and 11 are serial and touch no file Tasks 7-9 touch.

---

## Server slice — notes on the fixed contract before Task 1

Everything below is read off the repo at HEAD of 2026-09-12. Four items change
or extend what the batch context fixed; each is stated here so an implementer
who hits one does not assume the plan is wrong.

**1. `encodeCell` is not in `contract.ts`, and cannot be.** The batch context
says "cells encoded through the contract's existing `encodeCell`". `encodeCell`
is a **private** function in `packages/studio/src/lanes/database/read.ts:174-202`,
and it uses `Buffer.from(...)` (`read.ts:185`) to base64 a `bytea`. `contract.ts`
is imported by the browser bundle and is free of node APIs by design
(`contract.ts:1-11`), so the encoder cannot move there. Task 2 extracts
`encodeCell` and `elapsedSince` (`read.ts:204-205`) into a new server-side
`lanes/database/cells.ts` and has `read.ts` import them, so the console and the
explorer share one encoder byte-for-byte. The `Buffer` call moves verbatim: it
is pre-existing, `oxlint` does not currently flag it (verified:
`bunx oxlint packages/studio/src/lanes/database/read.ts` reports five
`anti-slop` warnings and no `no-restricted-globals` error), and rewriting a
working base64 path is not this phase's work.

**2. `statementResultSchema` cannot carry a line range as specified, and the
console needs one.** The batch context's `statementResultSchema` has
`index/sql/kind/columns/rows/rowCount/truncated/tookMs`. Task 1's splitter is
required to report 1-based `startLine`/`endLine` "so the editor can underline
the statement that failed", and there is no other per-statement wire object.
Task 1 therefore lands `statementLocationSchema = z.object({ index, startLine,
endLine })` and defines `statementResultSchema = statementLocationSchema.extend({
… })`. `StatementResult` still has every field the context named, plus the two
numbers the underlining needs.

**3. A failed run answers the error envelope, not a partial `QueryResult`.**
`queryResultSchema` is `{ statements, totalMs }` — it has no error channel. So a
run whose third statement fails cannot return the first two statements'
results; it answers `DatabaseErrorBody`. To keep the underlining story whole,
Task 1 adds one optional field to the existing error envelope —
`statement: statementLocationSchema.optional()` — and one optional member to
`StudioDatabaseError`. No other lane populates it, and every existing consumer
reads `{ code, message }` unchanged.

**4. The explain tree travels in the statement's single cell.**
`statementResultSchema` has no `plan` field, `explainNodeSchema` is in
browser-safe `contract.ts`, and `parseExplainJson` is server-side. Agreed with
`DraftResultsSlice` and recorded here: a statement classified `explain` answers
`kind: "explain"`, `columns: ["plan"]`, `rows: [[nodes]]` — one row, one cell,
the cell being the `ExplainNode[]` — `rowCount: nodes.length`,
`truncated: false`. The UI validates with
`z.array(explainNodeSchema).safeParse(statement.rows[0][0])` at its boundary and
never re-parses postgres' own plan keys.

`[UNCONFIRMED]` marks, all narrow:

- `[UNCONFIRMED]` **`select pg_cancel_backend($1)` inside `begin read only`.**
  The read-only check applies to commands that write, not to a function that
  sends a signal, and the cancelling connection comes from the same pool and so
  runs as the same role (no `pg_signal_backend` grant needed). Not executed
  here. Task 2's Docker-gated cancel case is exactly the proof; if it fails with
  `25006`, the fallback is to issue the cancel through `executor.session` with no
  surrounding transaction, which needs one extra `SqlExecutor` capability and no
  design change.
- `[UNCONFIRMED]` **`ExplainNode` being assignable to `CellValue` without a
  cast.** `ExplainNode` is a type alias, so TypeScript gives it an implicit index
  signature and `rows: [[nodes]]` should type-check against `CellValue[][]`. If
  the compiler disagrees, the fallback is one `// SAFETY:` cast at the single
  assignment site in `explainResult` — not a contract change.
- `[UNCONFIRMED]` **`pg`'s `fields` surviving the structural `QueryRows` widen.**
  `pg`'s `QueryResult.fields` is `FieldDef[]`, each with `name: string` plus
  extras, which satisfies `readonly { name: string }[]`. Kysely's
  `executeQuery` returns rows only, hence the first-row-keys fallback in
  `columnsOf`. Not compiled here.

---

### Task 1: The console wire contract, statement splitting and classification

**Why the contract lands here and not in Task 4**

The batch context assigns the contract additions to Task 4. That ordering cannot
execute: Task 2 imports `QUERY_STATEMENTS_MAX`, `QUERY_ROWS_MAX`,
`QUERY_TIMEOUT_MS_DEFAULT`, `QUERY_TIMEOUT_MS_MAX`, `queryResultSchema` and the
three new error codes, and Task 3 imports `ExplainNode`. So the wire vocabulary
lands first, in the task that already has to touch `contract.ts` for
`StatementKind` — `classifyStatement`'s return type is the contract's own kind
union plus `"write"`. Task 4 then adds only routes, lane methods and the journal
decision.

**Why a keyword check at all, when it is not the boundary**

It is a message-quality device and the plan says so in the module header. The
security boundary is postgres': every console run happens inside
`begin read only` on one pinned connection (`executor.ts:131-161`), so a write
the classifier misses is refused by the server with SQLSTATE `25006` and rolled
back — no allowlist to keep in sync, no flag to forget. What the classifier buys
is a refusal that names the statement, its keyword and its line range _before
anything is sent_, instead of a driver sentence about a read-only transaction
that the developer has to decode. The Docker-gated case in Task 2 asserts both
halves: the classifier refuses, and postgres refuses when the classifier is
bypassed.

**Files:**

- Modify: `packages/studio/src/lanes/database/contract.ts` (error-code doc
  block `:179-188`, `databaseErrorCodeSchema` `:189-197`, `databaseErrorSchema`
  `:200-203`; append the console block after `decodeRowsQuery`, which ends at
  `:264`)
- Modify: `packages/studio/src/lanes/database/errors.ts` (`StudioDatabaseError`
  `:8-16`, `DATABASE_ERROR_STATUS` `:19-28`)
- Create: `packages/studio/src/lanes/database/run.ts`
- Test: `packages/studio/tests/database-run.test.ts` (create)

Not touched by this task: `executor.ts`, `read.ts`, `introspect.ts`,
`index.ts`, `connector.ts`. If a diff in this task reaches any of them it is
wrong.

**Interfaces:**

- Consumes: `cellValueSchema` / `CellValue` (`contract.ts:133-153`),
  `DatabaseErrorCode` (`contract.ts:198`), `z` from `zod` (already imported at
  `contract.ts:12`).
- Produces, in `contract.ts`:

```ts
QUERY_SQL_MAX_CHARS = 100_000;
QUERY_STATEMENTS_MAX = 10;
QUERY_ROWS_MAX = 500;
QUERY_TIMEOUT_MS_DEFAULT = 10_000;
QUERY_TIMEOUT_MS_MAX = 30_000;
queryRequestSchema; type QueryRequest
cancelRequestSchema; type CancelRequest
cancelResultSchema;  type CancelResult
statementKindSchema; type StatementKind        // "rows" | "explain" | "empty"
statementLocationSchema; type StatementLocation
statementResultSchema; type StatementResult
queryResultSchema;   type QueryResult
explainNodeSchema;   type ExplainNode
databaseErrorCodeSchema += "too_many_statements" | "write_statement" | "cancelled"
databaseErrorSchema += statement?: StatementLocation
```

- Produces, in `errors.ts`: `DATABASE_ERROR_STATUS` gains
  `too_many_statements: 400`, `write_statement: 403`, `cancelled: 499`;
  `StudioDatabaseError` gains `readonly statement: StatementLocation | null`
  and a third constructor parameter defaulting to `null`.
- Produces, in `run.ts`:

```ts
export type SplitStatement = {
	sql: string;
	startLine: number;
	endLine: number;
};
export type StatementClass = StatementKind | "write";
export const splitStatements: (sql: string) => SplitStatement[];
export const classifyStatement: (sql: string) => StatementClass;
export const leadingKeyword: (sql: string) => string;
```

- Consumed by: Task 2 (`splitStatements`, `classifyStatement`,
  `leadingKeyword`, every contract constant), Task 3 (`ExplainNode`,
  `explainNodeSchema`), Task 4 (`queryRequestSchema`, `cancelRequestSchema`,
  `cancelResultSchema`, `QueryResult`, `CancelResult`, the status table).

**What the splitter must survive, and what it deliberately does not**

Lifted from data-peek's `splitStatements`
(`/tmp/data-peek/apps/desktop/src/main/lib/sql-parser.ts:110-363`, MIT,
Copyright (c) 2024 Rohith Gilla) with its line-range walk
(`lib/parse-statements.ts:37-85`) folded in. Kept: single-quote doubling,
double-quoted identifiers, dollar quotes including tagged ones, `--` line
comments, `/* */` block comments **with nesting** — postgres nests them, which
is why data-peek's postgres config sets `nestedBlockComments`, and
`/* a /* b */ c */ select 1` is one statement. Dropped, because this lane is
postgres-only: backtick identifiers, `[bracket]` identifiers, `#` line
comments, and the whole `routineBodyBlocks` / `BEGIN…END` depth machine
(`sql-parser.ts:82-101, :297-322`) — a `create function` body is a write and is
refused before it is ever split on.

Three deliberate deviations from the lifted code:

- **`$1` is a parameter, not a dollar quote.** data-peek's tag scanner accepts
  any `[a-zA-Z0-9_$]` run (`sql-parser.ts:213-226`), so `$1$` reads as an
  opening tag and swallows the rest of the document. A postgres dollar-quote tag
  follows identifier rules and cannot start with a digit, so the tag is rejected
  when the first character after `$` is one.
- **`E'…\'…'` escapes.** Postgres runs with `standard_conforming_strings = on`,
  so a backslash is literal in an ordinary string but _does_ escape in an
  `E'…'` string. data-peek gates backslash escaping on the dialect
  (`backslashEscape`, MySQL only); here it is gated on the `E` prefix, so
  `select E'it\'s; fine'` is one statement and `select 'a\'` is not
  mis-continued.
- **Line numbers are tracked while scanning.** data-peek re-finds each
  statement in the source with `indexOf` and counts newlines
  (`parse-statements.ts:49-71`), which needs a fallback branch when the search
  fails. Counting during the single pass cannot fail.

Unterminated runs — a string, comment or dollar quote with no close — consume
the rest of the document and are emitted as one statement. Postgres reports the
syntax error, and the lane maps it to `query_failed`; inventing a recovery point
would only move the error somewhere the user did not type.

CRLF: `\r` is whitespace, so it is trimmed off statement boundaries and never
begins or ends a `sql` slice; only `\n` advances the line counter. An
_interior_ `\r` does survive, because a statement is emitted as one
`sql.slice(start, end)` of the original document rather than rebuilt from its
tokens: `splitStatements("select\r\n1")` returns `"select\r\n1"`, CR included.
Nothing downstream cares — Postgres treats it as whitespace, and the editor's
underlining works off the line numbers, not the slice.

**How `WITH … UPDATE` is detected**

By walking the CTE list, not by searching for keywords. `WITH` is followed by
`[RECURSIVE]` and then a comma-separated list of `name [(cols)] AS [NOT]
[MATERIALIZED] ( body )`; the main statement follows the last one. The walker
skips each parenthesised body with a paren counter that also skips strings and
comments, classifies the first keyword _inside_ each body (so
`with d as (delete from t returning *) select * from d` is a write, which it
genuinely is), and then classifies the first main keyword it finds after the
list. Anything the walker does not recognise classifies as `"write"` — the
console refuses what it cannot read rather than guessing, and the postgres fence
means a wrong guess in the permissive direction would be the expensive one.
Recursion is capped at eight levels of nesting so a pathological
`with a as (with b as (…))` cannot exhaust the stack; past the cap the answer is
`"write"`.

Scanning for a bare `UPDATE`/`INSERT` token anywhere in the text was rejected:
`MERGE` is a non-reserved word in postgres, so `select merge from t` would be
refused for no reason.

**Why `SHOW` is refused, and why the message never lies about it**

The read set is `SELECT`, `TABLE`, `VALUES` and the `WITH`/`EXPLAIN` forms that
resolve to them. Everything else — `UPDATE`, `CREATE`, `SET`, `SHOW`, `CALL` —
classifies `"write"`, because the error code the batch context fixed is
`write_statement` and the console runs SELECT and EXPLAIN only this phase. The
message is written so it is true of all of them:
``statement 2 starts with `SHOW`; the SQL console runs SELECT and EXPLAIN only in this phase.``
It never claims the statement writes.

- [x] **Step 1: Write the failing test**

Create `packages/studio/tests/database-run.test.ts`. No Docker: everything here
is a pure function over a string.

```ts
/**
 * The console's statement layer: what one document splits into, and what each
 * statement is allowed to be.
 *
 * These are the cases a SQL console actually meets — a semicolon inside a
 * string, a `--` comment that mentions one, a dollar-quoted body, `$1`, CRLF
 * from a pasted file — and the line ranges the editor underlines with. None of
 * it needs a database, which is why it is proven here rather than behind the
 * Docker gate.
 */
import { describe, expect, it } from "vitest";

import {
	QUERY_ROWS_MAX,
	QUERY_SQL_MAX_CHARS,
	QUERY_TIMEOUT_MS_MAX,
	queryRequestSchema,
} from "../src/lanes/database/contract";
import {
	classifyStatement,
	leadingKeyword,
	splitStatements,
} from "../src/lanes/database/run";

/** `[sql, startLine, endLine]` per statement, which is all these cases read. */
const split = (sql: string): Array<[string, number, number]> =>
	splitStatements(sql).map((statement) => [
		statement.sql,
		statement.startLine,
		statement.endLine,
	]);

describe("console statement splitting", () => {
	it("splits on top-level semicolons and reports 1-based line ranges", () => {
		expect(split("select 1; select 2")).toEqual([
			["select 1", 1, 1],
			["select 2", 1, 1],
		]);

		expect(split("select\n  1\n;\nselect 2\n")).toEqual([
			["select\n  1", 1, 2],
			["select 2", 4, 4],
		]);

		// A leading comment belongs to the statement it introduces: the editor
		// underlines what the user sees as one unit.
		expect(split("-- first\nselect 1;\nselect 2")).toEqual([
			["-- first\nselect 1", 1, 2],
			["select 2", 3, 3],
		]);
	});

	it("never splits inside a string, an identifier or a dollar-quoted block", () => {
		expect(split("select ';' as a; select 2")).toEqual([
			["select ';' as a", 1, 1],
			["select 2", 1, 1],
		]);
		expect(split('select 1 as "a;b"')).toEqual([['select 1 as "a;b"', 1, 1]]);
		expect(split("select 'it''s; fine'")).toEqual([
			["select 'it''s; fine'", 1, 1],
		]);
		// `E'…'` is an escape string, so the backslash escapes the quote and the
		// literal does not end until the second one.
		expect(split("select E'it\\'s; fine'")).toEqual([
			["select E'it\\'s; fine'", 1, 1],
		]);
		expect(split("select $$a;b$$")).toEqual([["select $$a;b$$", 1, 1]]);
		expect(split("select $tag$a;b$tag$ ; select 2")).toEqual([
			["select $tag$a;b$tag$", 1, 1],
			["select 2", 1, 1],
		]);
		expect(split("select $body$\nline;\n$body$ ; select 2")).toEqual([
			["select $body$\nline;\n$body$", 1, 3],
			["select 2", 3, 3],
		]);
		// `$1` is a bind parameter, not an opening tag: the rest of the document
		// must survive it.
		expect(split("select * from t where id = $1; select 2")).toEqual([
			["select * from t where id = $1", 1, 1],
			["select 2", 1, 1],
		]);
	});

	it("never splits inside a comment, and nests block comments", () => {
		expect(split("select 1 -- ; not a split\n;\nselect 2")).toEqual([
			["select 1 -- ; not a split", 1, 1],
			["select 2", 3, 3],
		]);
		expect(split("select 1 /* ; */ ; select 2")).toEqual([
			["select 1 /* ; */", 1, 1],
			["select 2", 1, 1],
		]);
		// Postgres nests block comments, so the inner `*/` does not close the
		// outer one and the `;` stays inside.
		expect(split("/* a /* b ; */ c */ select 1")).toEqual([
			["/* a /* b ; */ c */ select 1", 1, 1],
		]);
	});

	it("drops empty statements and survives CRLF", () => {
		expect(split("select 1;")).toEqual([["select 1", 1, 1]]);
		expect(split("select 1;;   ;")).toEqual([["select 1", 1, 1]]);
		expect(split("   \n  ")).toEqual([]);
		expect(split("select 1;\r\nselect 2;\r\n")).toEqual([
			["select 1", 1, 1],
			["select 2", 2, 2],
		]);
	});
});

describe("console statement classification", () => {
	it("classifies what the console may run", () => {
		const cases: Array<[string, string]> = [
			["select 1", "rows"],
			["  -- lead\n  select 1", "rows"],
			["/* lead */ table users", "rows"],
			["values (1), (2)", "rows"],
			["(select 1) union all (select 2)", "rows"],
			["", "empty"],
			["-- just a comment", "empty"],
			["/* nothing at all */", "empty"],
			["update t set x = 1", "write"],
			["insert into t values (1)", "write"],
			["delete from t", "write"],
			["create table t (id int)", "write"],
			["truncate t", "write"],
			["set statement_timeout = 1", "write"],
			// Not a write, but not something this phase runs either; the refusal
			// message names the keyword and claims nothing more.
			["show statement_timeout", "write"],
		];

		for (const [sql, expected] of cases) {
			expect([sql, classifyStatement(sql)]).toEqual([sql, expected]);
		}
	});

	it("resolves WITH to the statement it actually runs", () => {
		const cases: Array<[string, string]> = [
			["with a as (select 1) select * from a", "rows"],
			["with a as not materialized (select 1) select * from a", "rows"],
			["with a (n) as (select 1) select n from a", "rows"],
			[
				"with recursive t(n) as (select 1 union all select n + 1 from t where n < 5) select n from t",
				"rows",
			],
			["with a as (select 1), b as (select 2) select * from a, b", "rows"],
			["with a as (select 1) update t set x = 1", "write"],
			["with a as (select 1) insert into t select 1 from a", "write"],
			// A data-modifying CTE writes even though the outer statement selects.
			["with d as (delete from t returning *) select * from d", "write"],
			["with u as (update t set x = 1 returning *) select * from u", "write"],
			// A `;` inside a CTE body's string must not have split this earlier.
			["with a as (select ';' as s) select * from a", "rows"],
		];

		for (const [sql, expected] of cases) {
			expect([sql, classifyStatement(sql)]).toEqual([sql, expected]);
		}
	});

	it("classifies EXPLAIN by what it explains", () => {
		const cases: Array<[string, string]> = [
			["explain select 1", "explain"],
			["explain analyze select 1", "explain"],
			["explain analyse verbose select 1", "explain"],
			["explain (analyze, buffers, format json) select 1", "explain"],
			["explain (format json) with a as (select 1) select * from a", "explain"],
			["explain update t set x = 1", "write"],
			["explain (analyze) delete from t", "write"],
			[
				"explain (analyze) with d as (delete from t returning *) select * from d",
				"write",
			],
		];

		for (const [sql, expected] of cases) {
			expect([sql, classifyStatement(sql)]).toEqual([sql, expected]);
		}
	});

	it("names the keyword a refusal has to quote", () => {
		expect(leadingKeyword("  -- c\n  update t set x = 1")).toBe("UPDATE");
		expect(leadingKeyword("/* c */ select 1")).toBe("SELECT");
		expect(leadingKeyword("   ")).toBe("");
	});
});

describe("console request contract", () => {
	// The route hands the body straight to this schema, so these are the bounds
	// a caller actually meets.
	it("refuses a request outside the console's bounds", () => {
		const base = { sql: "select 1", runId: "run-abcdef12" };

		expect(queryRequestSchema.safeParse(base).success).toBe(true);
		expect(queryRequestSchema.safeParse({ ...base, sql: "" }).success).toBe(
			false,
		);
		expect(
			queryRequestSchema.safeParse({
				...base,
				sql: "s".repeat(QUERY_SQL_MAX_CHARS + 1),
			}).success,
		).toBe(false);
		expect(
			queryRequestSchema.safeParse({ ...base, runId: "short" }).success,
		).toBe(false);
		expect(
			queryRequestSchema.safeParse({
				...base,
				timeoutMs: QUERY_TIMEOUT_MS_MAX + 1,
			}).success,
		).toBe(false);
		expect(
			queryRequestSchema.safeParse({ ...base, rowLimit: QUERY_ROWS_MAX + 1 })
				.success,
		).toBe(false);
		expect(queryRequestSchema.safeParse({ ...base, rowLimit: 0 }).success).toBe(
			false,
		);
	});
});
```

- [x] **Step 2: Run it and watch it fail**

Run, from `packages/studio`:

```bash
bunx vitest run --config ../../vitest.config.ts tests/database-run.test.ts
```

Expected: FAIL — the suite does not even load:
`Failed to resolve import "../src/lanes/database/run"`, and at type-check
`Module '"../src/lanes/database/contract"' has no exported member
'queryRequestSchema'`.

- [x] **Step 3: Add the console block to the contract**

In `packages/studio/src/lanes/database/contract.ts`. First extend the error
vocabulary in place. Replace the doc block and enum at `:179-197` with:

```ts
/**
 * Errors the lane reports with a stable code so the UI can explain them
 * instead of showing a raw driver message:
 * - `no_sql_access`: the app passed an adapter factory, so no driver survives
 *   on `options.database` and raw reads are impossible.
 * - `unsupported_dialect`: the driver is not one the lane can read.
 * - `unknown_table` / `unknown_column`: identifier not in the snapshot.
 * - `timeout`: the statement exceeded the lane's timeout.
 * - `query_failed`: the database rejected the query.
 * - `too_many_statements`: the console document holds more statements than one
 *   run may carry.
 * - `write_statement`: the console runs SELECT and EXPLAIN only this phase, and
 *   this statement is neither. The refusal happens before the statement is
 *   sent; the fence behind it is postgres' own `begin read only`.
 * - `cancelled`: the caller cancelled this run through `/cancel`, or closed the
 *   socket it was running on.
 */
export const databaseErrorCodeSchema = z.enum([
	"no_sql_access",
	"unsupported_dialect",
	"unknown_table",
	"unknown_column",
	"invalid_query",
	"timeout",
	"query_failed",
	"too_many_statements",
	"write_statement",
	"cancelled",
]);
```

Then replace `databaseErrorSchema` at `:200-203`:

```ts
export const databaseErrorSchema = z.object({
	code: databaseErrorCodeSchema,
	message: z.string(),
	/**
	 * Which statement of a console run failed, when the failure belongs to one.
	 * The editor underlines this range; no other lane populates it.
	 */
	statement: statementLocationSchema.optional(),
});
export type DatabaseErrorBody = z.infer<typeof databaseErrorSchema>;
```

`statementLocationSchema` has to be declared above that, so put the whole
console block **before** the error section — immediately after `rowCountSchema`
/ `RowCount` (`:171-177`) and before the error doc block:

```ts
/**
 * The SQL console (Layer B, phase 8). Read-only this phase: the console runs
 * SELECT and EXPLAIN, and the fence is postgres' own `begin read only` on a
 * pinned connection (`executor.ts`), not the keyword check in `run.ts`.
 */
export const QUERY_SQL_MAX_CHARS = 100_000;
export const QUERY_STATEMENTS_MAX = 10;
export const QUERY_ROWS_MAX = 500;
export const QUERY_TIMEOUT_MS_DEFAULT = 10_000;
export const QUERY_TIMEOUT_MS_MAX = 30_000;

export const queryRequestSchema = z.object({
	sql: z.string().min(1).max(QUERY_SQL_MAX_CHARS),
	/**
	 * The caller's id for this run, and the only handle `/cancel` has. The
	 * client generates it; the lane refuses a second run under the same id
	 * while the first is in flight.
	 */
	runId: z.string().min(8).max(64),
	timeoutMs: z.number().int().positive().max(QUERY_TIMEOUT_MS_MAX).optional(),
	rowLimit: z.number().int().positive().max(QUERY_ROWS_MAX).optional(),
});
export type QueryRequest = z.infer<typeof queryRequestSchema>;

export const cancelRequestSchema = z.object({
	runId: z.string().min(8).max(64),
});
export type CancelRequest = z.infer<typeof cancelRequestSchema>;

/** `false` when the run had already finished — a late click, not an error. */
export const cancelResultSchema = z.object({ cancelled: z.boolean() });
export type CancelResult = z.infer<typeof cancelResultSchema>;

/**
 * What a statement produced. `empty` is a comment-only statement: it is kept in
 * the results so the indexes line up with the document, and it is never sent to
 * the database. `explain` carries its plan as the single cell of a single row
 * (`columns: ["plan"]`), already normalized into {@link ExplainNode}s.
 */
export const statementKindSchema = z.enum(["rows", "explain", "empty"]);
export type StatementKind = z.infer<typeof statementKindSchema>;

/** Where a statement sits in the document the caller submitted, 1-based lines. */
export const statementLocationSchema = z.object({
	index: z.number().int().nonnegative(),
	startLine: z.number().int().positive(),
	endLine: z.number().int().positive(),
});
export type StatementLocation = z.infer<typeof statementLocationSchema>;

export const statementResultSchema = statementLocationSchema.extend({
	sql: z.string(),
	kind: statementKindSchema,
	columns: z.array(z.string()),
	rows: z.array(z.array(cellValueSchema)),
	/** Rows in this payload — the capped count when `truncated`. */
	rowCount: z.number().int().nonnegative(),
	truncated: z.boolean(),
	tookMs: z.number().nonnegative(),
});
export type StatementResult = z.infer<typeof statementResultSchema>;

export const queryResultSchema = z.object({
	statements: z.array(statementResultSchema),
	totalMs: z.number().nonnegative(),
});
export type QueryResult = z.infer<typeof queryResultSchema>;

/**
 * One node of a postgres plan, normalized so the UI never reads postgres' own
 * key names. `actualMs` is inclusive wall time already multiplied by loops;
 * `rowsPlanned`/`rowsActual` stay per-loop as postgres reports them. Every
 * measured field is null for a plan taken without ANALYZE.
 */
export type ExplainNode = {
	/** e.g. `Seq Scan on customers`, `Index Scan using customers_pkey on customers`. */
	label: string;
	costTotal: number | null;
	rowsPlanned: number | null;
	rowsActual: number | null;
	actualMs: number | null;
	/** Display lines: `Filter: …`, `Buffers: shared hit=…`, `Loops: …`. */
	detail: string[];
	children: ExplainNode[];
};

export const explainNodeSchema: z.ZodType<ExplainNode> = z.lazy(() =>
	z.object({
		label: z.string(),
		costTotal: z.number().nullable(),
		rowsPlanned: z.number().nullable(),
		rowsActual: z.number().nullable(),
		actualMs: z.number().nullable(),
		detail: z.array(z.string()),
		children: z.array(explainNodeSchema),
	}),
);
```

- [x] **Step 4: Give the error type a statement, and the new codes a status**

In `packages/studio/src/lanes/database/errors.ts`, replace `:6-28`:

```ts
import type { DatabaseErrorCode, StatementLocation } from "./contract";

export class StudioDatabaseError extends Error {
	readonly code: DatabaseErrorCode;
	/**
	 * Which statement of a console run this failure belongs to, when it belongs
	 * to one. The wire carries it so the editor can underline the statement
	 * instead of the whole document; a lane read never sets it.
	 */
	readonly statement: StatementLocation | null;

	constructor(
		code: DatabaseErrorCode,
		message: string,
		statement: StatementLocation | null = null,
	) {
		super(message);
		this.name = "StudioDatabaseError";
		this.code = code;
		this.statement = statement;
	}
}

/** HTTP status per lane error code. */
export const DATABASE_ERROR_STATUS: Record<DatabaseErrorCode, number> = {
	// The instance simply cannot serve raw reads: not the caller's mistake.
	no_sql_access: 501,
	unsupported_dialect: 501,
	unknown_table: 400,
	unknown_column: 400,
	invalid_query: 400,
	timeout: 504,
	query_failed: 400,
	too_many_statements: 400,
	// Not 400: the request is well-formed and the lane understood it exactly.
	// It is refused because the console is read-only this phase.
	write_statement: 403,
	// nginx's "client closed request". The caller asked for this outcome, so it
	// is reported rather than dressed up as a server failure.
	cancelled: 499,
};
```

- [x] **Step 5: Implement the splitter and the classifier**

Create `packages/studio/src/lanes/database/run.ts`. This step writes the pure
half only; Task 2 appends `runQuery` to the same file and Task 3 appends
`parseExplainJson`.

```ts
/**
 * The SQL console's statement layer: what one document splits into, and what
 * each statement is.
 *
 * The splitter is a postgres-only reduction of data-peek's dialect-aware
 * splitter (apps/desktop/src/main/lib/sql-parser.ts, MIT, Copyright (c) 2024
 * Rohith Gilla) with its line-range walk (lib/parse-statements.ts) folded in:
 * the same literal, comment and dollar-quote skipping, without the MySQL
 * backtick, `[bracket]`, `#`-comment and routine-`BEGIN…END` branches this lane
 * cannot meet, and with line numbers tracked during the single pass instead of
 * by re-finding each statement in the source.
 *
 * `classifyStatement` is a MESSAGE-QUALITY device, not a security boundary. The
 * boundary is postgres': every console run happens inside `begin read only`, so
 * a write the classifier misses is refused by the server with SQLSTATE 25006
 * and rolled back. What the classifier buys is a refusal that names the
 * statement, its keyword and its lines before anything is sent.
 */
import type { StatementKind } from "./contract";

/** One statement of a console document, with its 1-based line range. */
export type SplitStatement = {
	sql: string;
	startLine: number;
	endLine: number;
};

/** The wire's statement kinds plus the class the console refuses. */
export type StatementClass = StatementKind | "write";

const isSpace = (char: string): boolean =>
	char === " " ||
	char === "\n" ||
	char === "\r" ||
	char === "\t" ||
	char === "\f" ||
	char === "\v";

/** A word may start with a letter or `_`; `$` never starts one here. */
const isWordStart = (char: string): boolean =>
	(char >= "a" && char <= "z") || (char >= "A" && char <= "Z") || char === "_";

const isDigit = (char: string): boolean => char >= "0" && char <= "9";

const isWordChar = (char: string): boolean =>
	isWordStart(char) || isDigit(char);

/**
 * `E'…'` is an escape string: a backslash escapes the next character. An
 * ordinary `'…'` does not, because postgres runs with
 * `standard_conforming_strings = on`.
 */
const isEscapeString = (sql: string, at: number): boolean => {
	const prefix = sql[at - 1] ?? "";
	if (prefix !== "E" && prefix !== "e") return false;
	const before = sql[at - 2];
	return before === undefined || !isWordChar(before);
};

const skipQuoted = (
	sql: string,
	at: number,
	quote: string,
	backslash: boolean,
): number => {
	let i = at + 1;
	while (i < sql.length) {
		const char = sql[i] ?? "";
		if (backslash && char === "\\") {
			i += 2;
			continue;
		}
		if (char === quote) {
			// A doubled quote is one literal character, not the end.
			if (sql[i + 1] === quote) {
				i += 2;
				continue;
			}
			return i + 1;
		}
		i++;
	}
	return sql.length;
};

const skipLineComment = (sql: string, at: number): number => {
	// Stops AT the newline, so the caller's line counter still sees it.
	const end = sql.indexOf("\n", at + 2);
	return end === -1 ? sql.length : end;
};

/** Postgres nests block comments, so an inner `*​/` closes only the inner one. */
const skipBlockComment = (sql: string, at: number): number => {
	let depth = 0;
	let i = at;
	while (i < sql.length) {
		if (sql[i] === "/" && sql[i + 1] === "*") {
			depth++;
			i += 2;
			continue;
		}
		if (sql[i] === "*" && sql[i + 1] === "/") {
			depth--;
			i += 2;
			if (depth === 0) return i;
			continue;
		}
		i++;
	}
	return sql.length;
};

/**
 * The index just past a dollar-quoted block. A tag follows identifier rules, so
 * `$1` is a bind parameter and not an opening tag — the deviation from
 * data-peek's scanner that keeps a parameterized statement from swallowing the
 * rest of the document.
 */
const skipDollarQuoted = (sql: string, at: number): number => {
	if (isDigit(sql[at + 1] ?? "")) return -1;
	let i = at + 1;
	while (i < sql.length && isWordChar(sql[i] ?? "")) i++;
	if (sql[i] !== "$") return -1;
	const tag = sql.slice(at, i + 1);
	const close = sql.indexOf(tag, i + 1);
	return close === -1 ? sql.length : close + tag.length;
};

/**
 * The index just past the literal, comment or dollar-quoted block starting at
 * `at`, or -1 when `at` is ordinary text. An unterminated run consumes the rest
 * of the document: postgres reports the syntax error, and inventing a recovery
 * point would only move it somewhere the user did not type.
 */
const skipOpaque = (sql: string, at: number): number => {
	const char = sql[at] ?? "";
	if (char === "'") return skipQuoted(sql, at, "'", isEscapeString(sql, at));
	if (char === '"') return skipQuoted(sql, at, '"', false);
	if (char === "-" && sql[at + 1] === "-") return skipLineComment(sql, at);
	if (char === "/" && sql[at + 1] === "*") return skipBlockComment(sql, at);
	if (char === "$") return skipDollarQuoted(sql, at);
	return -1;
};

/**
 * Split a console document into statements with 1-based line ranges. A trailing
 * semicolon and an empty statement between two of them produce nothing; a
 * leading comment belongs to the statement it introduces, because that is the
 * unit the editor underlines.
 */
export const splitStatements = (sql: string): SplitStatement[] => {
	const statements: SplitStatement[] = [];
	let line = 1;
	let start = -1;
	let end = -1;
	let startLine = 1;
	let endLine = 1;
	let i = 0;

	const flush = (): void => {
		if (start !== -1 && end > start) {
			statements.push({ sql: sql.slice(start, end), startLine, endLine });
		}
		start = -1;
		end = -1;
	};

	while (i < sql.length) {
		const char = sql[i] ?? "";
		if (char === "\n") {
			line++;
			i++;
			continue;
		}
		if (isSpace(char)) {
			i++;
			continue;
		}
		if (char === ";") {
			flush();
			i++;
			continue;
		}

		const opaque = skipOpaque(sql, i);
		const next = opaque === -1 ? i + 1 : opaque;
		if (start === -1) {
			start = i;
			startLine = line;
		}
		for (let j = i; j < next; j++) {
			if (sql[j] === "\n") line++;
		}
		end = next;
		endLine = line;
		i = next;
	}

	flush();
	return statements;
};

/** A bare word (upper-cased) or a single punctuation character. */
type Token = { text: string; start: number; end: number };

/**
 * The next token at or after `at`, with whitespace and comments skipped. A
 * string, quoted identifier or dollar-quoted block reports its opening
 * character and an `end` past the whole run, so no scan walks into one.
 */
const nextToken = (sql: string, at: number): Token | null => {
	let i = at;
	while (i < sql.length) {
		const char = sql[i] ?? "";
		if (isSpace(char)) {
			i++;
			continue;
		}
		if (
			(char === "-" && sql[i + 1] === "-") ||
			(char === "/" && sql[i + 1] === "*")
		) {
			i = skipOpaque(sql, i);
			continue;
		}
		break;
	}
	if (i >= sql.length) return null;

	const char = sql[i] ?? "";
	if (isWordStart(char)) {
		let end = i + 1;
		while (end < sql.length && isWordChar(sql[end] ?? "")) end++;
		return { text: sql.slice(i, end).toUpperCase(), start: i, end };
	}
	const opaque = skipOpaque(sql, i);
	return { text: char, start: i, end: opaque === -1 ? i + 1 : opaque };
};

/** The index just past the `)` matching the `(` at `at`. */
const skipParens = (sql: string, at: number): number => {
	let depth = 0;
	let i = at;
	while (i < sql.length) {
		const opaque = skipOpaque(sql, i);
		if (opaque !== -1) {
			i = opaque;
			continue;
		}
		const char = sql[i];
		if (char === "(") depth++;
		else if (char === ")") {
			depth--;
			i++;
			if (depth === 0) return i;
			continue;
		}
		i++;
	}
	return sql.length;
};

/** Leading keywords the console runs. Everything else is refused. */
const READ_KEYWORDS: Record<string, true> = {
	SELECT: true,
	TABLE: true,
	VALUES: true,
};

/** Words that may sit between `EXPLAIN` and the statement it explains. */
const EXPLAIN_WORDS: Record<string, true> = {
	ANALYZE: true,
	ANALYSE: true,
	VERBOSE: true,
};

/** Keywords that can open the statement a `WITH` list is attached to. */
const MAIN_KEYWORDS: Record<string, true> = {
	SELECT: true,
	TABLE: true,
	VALUES: true,
	INSERT: true,
	UPDATE: true,
	DELETE: true,
	MERGE: true,
	WITH: true,
};

/** Past this much nesting the classifier refuses rather than recurses. */
const CLASSIFY_MAX_DEPTH = 8;

const classifyFrom = (
	sql: string,
	at: number,
	depth: number,
): StatementClass => {
	const head = nextToken(sql, at);
	if (head === null) return "empty";
	if (depth > CLASSIFY_MAX_DEPTH) return "write";
	if (READ_KEYWORDS[head.text] === true) return "rows";
	if (head.text === "EXPLAIN") return classifyExplain(sql, head.end, depth);
	if (head.text === "WITH") return classifyWith(sql, head.end, depth);
	// A parenthesized query: `(select 1) union all (select 2)`.
	if (head.text === "(") return classifyFrom(sql, head.start + 1, depth + 1);
	return "write";
};

const classifyExplain = (
	sql: string,
	at: number,
	depth: number,
): StatementClass => {
	let cursor = at;
	for (;;) {
		const token = nextToken(sql, cursor);
		// `explain` with nothing after it is postgres' syntax error to report.
		if (token === null) return "explain";
		if (token.text === "(") {
			cursor = skipParens(sql, token.start);
			continue;
		}
		if (EXPLAIN_WORDS[token.text] === true) {
			cursor = token.end;
			continue;
		}
		break;
	}
	// Explaining a write is still a write: postgres' read-only transaction
	// refuses `explain analyze update …`, which executes the statement.
	return classifyFrom(sql, cursor, depth + 1) === "write" ? "write" : "explain";
};

/**
 * Walk the CTE list and classify the statement it is attached to.
 *
 * `WITH [RECURSIVE] name [(cols)] AS [NOT] [MATERIALIZED] ( body ) [, …] stmt`.
 * Each body is classified in its own right, because a data-modifying CTE
 * (`with d as (delete … returning *) select * from d`) writes even though the
 * outer statement selects. A shape the walker does not recognize classifies as
 * `write`: the console refuses what it cannot read rather than guessing.
 */
const classifyWith = (
	sql: string,
	at: number,
	depth: number,
): StatementClass => {
	let cursor = at;
	const recursive = nextToken(sql, cursor);
	if (recursive !== null && recursive.text === "RECURSIVE") {
		cursor = recursive.end;
	}

	for (;;) {
		const name = nextToken(sql, cursor);
		if (name === null) return "write";
		cursor = name.end;

		let head = nextToken(sql, cursor);
		if (head === null) return "write";
		if (head.text === "(") {
			// The CTE's column list.
			cursor = skipParens(sql, head.start);
			head = nextToken(sql, cursor);
			if (head === null) return "write";
		}
		if (head.text !== "AS") return "write";
		cursor = head.end;

		for (;;) {
			const modifier = nextToken(sql, cursor);
			if (modifier === null) return "write";
			if (modifier.text === "NOT" || modifier.text === "MATERIALIZED") {
				cursor = modifier.end;
				continue;
			}
			if (modifier.text !== "(") return "write";
			if (classifyFrom(sql, modifier.start + 1, depth + 1) === "write") {
				return "write";
			}
			cursor = skipParens(sql, modifier.start);
			break;
		}

		// Either the next CTE, or the main statement — with `SEARCH …` / `CYCLE
		// …` clauses skipped, since neither carries a statement keyword.
		let separated = false;
		while (!separated) {
			const token = nextToken(sql, cursor);
			if (token === null) return "write";
			if (token.text === ",") {
				cursor = token.end;
				separated = true;
				continue;
			}
			if (token.text === "(") {
				cursor = skipParens(sql, token.start);
				continue;
			}
			if (MAIN_KEYWORDS[token.text] === true) {
				return classifyFrom(sql, token.start, depth + 1);
			}
			cursor = token.end;
		}
	}
};

/**
 * Name what a statement is, from its leading keyword with comments and
 * whitespace stripped. See the module header: this decides the quality of a
 * refusal, not whether a write can reach the database.
 */
export const classifyStatement = (sql: string): StatementClass =>
	classifyFrom(sql, 0, 0);

/** The statement's first bare word, so a refusal can quote what it saw. */
export const leadingKeyword = (sql: string): string =>
	nextToken(sql, 0)?.text ?? "";
```

- [x] **Step 6: Run the tests**

Run, from `packages/studio`:

```bash
bunx vitest run --config ../../vitest.config.ts tests/database-run.test.ts
```

Expected: 9 passed.

- [x] **Step 7: Commit**

```bash
git add packages/studio/src/lanes/database/contract.ts packages/studio/src/lanes/database/errors.ts packages/studio/src/lanes/database/run.ts packages/studio/tests/database-run.test.ts
git commit -m "feat(studio): split and classify console sql statements"
```

---

### Task 2: The read-only query runner

**The executor needs a second capability, and why**

`SqlExecutor` today is `{ dialect, query, close? }` (`executor.ts:21-25`).
`query` is the transactional unit: `readOnly` (`:131-161`) wraps **one**
statement in its own `begin read only` → `set local statement_timeout` →
statement → `commit`, and the connection never escapes the closure
(`poolExecutor:163-173`, `kyselyExecutor:175-193`,
`dialectExecutor:195-224`). A console run cannot be built on that: five
statements would be five transactions on five different pooled connections,
there would be no backend to cancel, and a cursor declared in one would not
exist in the next.

So this task adds `session`, which pins one connection for a whole callback and
opens no transaction of its own — the caller owns the transaction. `query` keeps
its exact current semantics, so every existing read is untouched.

**What the session means for the read-only fence**

One `begin read only` for the **whole run**, not per statement. `statement_
timeout` is a per-statement timer, so one `set local statement_timeout = N`
right after `begin` gives every statement in the run its own budget, and `set
local` still reverts with the transaction — no leftover budget on a pooled
connection the app reuses, which is the property `executor.ts:137-139` exists to
preserve.

**Statement 3 of 5 fails: exactly what happens**

The transaction rolls back — one transaction spans the run, so statements 1 and
2 lose their snapshot along with 3. Statements 4 and 5 are never sent. The run
answers the **error envelope**, not a partial `QueryResult`: `queryResultSchema`
is `{ statements, totalMs }` and has no error channel, so the two completed
results are discarded rather than returned half-labelled. The envelope carries
`code` (`query_failed`, `timeout` or `cancelled`), a message that names the
position — `statement 3 of 5 failed: relation "custmers" does not exist` — and
`statement: { index: 2, startLine, endLine }` so the editor underlines the
statement that failed rather than the document.

Nothing is lost that a read could have kept: a read-only transaction's rollback
discards no data, only the snapshot. If partial results ever need to survive a
failure, that is a `queryResultSchema` change and it belongs to whoever owns the
contract.

**How truncation is known without fetching everything**

Through a cursor, not by fetching and slicing. `select * from events` with a
500-row cap would otherwise buffer every row in the connector before throwing
them away. The run is already inside a transaction, which is exactly what
`declare … cursor` requires, so each `rows` statement becomes:

```
declare "senly_studio_cursor" no scroll cursor for <statement>
fetch forward <rowLimit + 1> from "senly_studio_cursor"
close "senly_studio_cursor"
```

One row past the cap is read and dropped. Its existence **is** the proof that
more rows existed; nothing beyond it is ever fetched. `rowCount` is the rows in
the payload — the capped count when `truncated` is true.

The statement text is interpolated, not bound: a cursor's query cannot be a
parameter. That is safe because `splitStatements` has already stripped the
trailing `;` (so the interpolation cannot end the `declare`), and because the
text is the user's own SQL running inside `begin read only` — there is nothing
to inject that they could not have typed directly.

**Cancellation: `pg_cancel_backend`, not a destroyed client**

data-peek cancels by destroying the handle — `release(true)` on a `PoolClient`,
`end()` on a `Client` (`/tmp/data-peek/apps/desktop/src/main/query-tracker.ts:53-106`).
That works in Electron against a pool the app owns. Here the pool belongs to the
application Studio booted, and dropping a connection out from under it is a cost
a read-only console has no right to impose.

So: the first statement inside the session is `select pg_backend_pid()`, and an
abort issues `select pg_cancel_backend($1)` through `executor.query` — which
takes its **own** pooled connection, because the session's connection is busy
inside the statement being cancelled. The signal ends the statement with
SQLSTATE `57014`, the transaction rolls back, and the connection returns to the
pool usable. Cost: one extra pool checkout per cancel, and a cancel is
best-effort — if the pool is exhausted the `statement_timeout` is the backstop.

**Telling a cancel from a timeout**

Both arrive as SQLSTATE `57014`, and `toDatabaseError` (`errors.ts:44-49`) maps
`57014` to `timeout`. The discriminator is the run's own `AbortSignal`, and the
check sits in `asRunError` in `run.ts` — the per-statement catch inside
`runQuery`, the one place that holds both the driver error and the signal. Only
`/cancel` for **this** `runId` (or the socket closing under it) aborts that
signal, so `signal.aborted === true` at the moment a statement fails means the
caller asked for this. A cancel that lands in the same millisecond as the
timeout reads as a cancel: the caller asked for one and got one.

**Files:**

- Modify: `packages/studio/src/lanes/database/executor.ts` (header `:1-18`,
  `SqlExecutor` `:21-25`, `QueryRows` `:30`, `readOnly` `:131-161`,
  `poolExecutor` `:163-173`, `kyselyExecutor` `:175-193`, `dialectExecutor`
  `:195-224`)
- Create: `packages/studio/src/lanes/database/cells.ts`
- Modify: `packages/studio/src/lanes/database/read.ts` (imports `:11-24`;
  delete `encodeCell` `:168-202` and `elapsedSince` `:204-205`)
- Modify: `packages/studio/src/lanes/database/run.ts` (append; no line in
  Task 1's half changes)
- Test: `packages/studio/tests/database-run.test.ts` (append),
  `packages/studio/tests/database-lane.test.ts` (append)

**Interfaces:**

- Consumes (Task 1): `splitStatements(sql: string): SplitStatement[]`,
  `classifyStatement(sql: string): StatementClass`,
  `leadingKeyword(sql: string): string`, `type SplitStatement = { sql: string;
startLine: number; endLine: number }`; from the contract
  `QUERY_STATEMENTS_MAX`, `QUERY_ROWS_MAX`, `QUERY_TIMEOUT_MS_DEFAULT`,
  `QUERY_TIMEOUT_MS_MAX`, `QueryRequest`, `QueryResult`, `StatementResult`,
  `StatementKind`, `CellValue`; from `errors.ts` `StudioDatabaseError` (three
  parameters) and `toDatabaseError`.
- Produces, in `executor.ts`:

```ts
export type SqlStatementResult = {
	rows: Record<string, unknown>[];
	fields: readonly { name: string }[];
};
export type SqlStatement = (
	text: string,
	params: readonly unknown[],
) => Promise<SqlStatementResult>;
// SqlExecutor gains:
	session<T>(run: (statement: SqlStatement) => Promise<T>): Promise<T>;
```

- Produces, in `cells.ts`: `encodeCell(value: unknown): CellValue`,
  `elapsedSince(started: number): number`.
- Produces, in `run.ts`:

```ts
export const runQuery: (input: {
	executor: SqlExecutor;
	request: QueryRequest;
	signal: AbortSignal;
}) => Promise<QueryResult>;
```

- Consumed by: Task 3 (`explainResult` calls `parseExplainJson`), Task 4
  (`runQuery` from the lane; `SqlExecutor.session` is not used outside `run.ts`).

**Known limitation, stated rather than hidden.** `pg` builds row objects, so two
output columns with the same name collapse to one key: `select 1 as a, 2 as a`
shows two columns both reading `1`. `fields` still reports both, so the column
count is right. Fixing it needs `rowMode: "array"`, which the shared executor
shape — kysely's `executeQuery` included — cannot express, and forking the
driver contract for that case is not worth it this phase.

- [x] **Step 1: Write the failing test**

Append to `packages/studio/tests/database-run.test.ts`. No Docker: the executor
is a hand-written fake of this repo's own `SqlExecutor`, which is the same thing
`stubLane` is in `database-routes.test.ts` — not module mocking.

```ts
/**
 * A fake executor that records every statement in order. It is the only way to
 * assert the shape of a run — one `begin read only`, one budget, the cursor
 * dance, the `commit`/`rollback` — without a database, and the statements it
 * records are exactly what postgres would have received.
 */
type FakeReply = { rows: Record<string, unknown>[]; fields: string[] };

const fakeExecutor = (
	reply: (text: string) => FakeReply | Error,
): { executor: SqlExecutor; sent: string[] } => {
	const sent: string[] = [];
	const executor: SqlExecutor = {
		dialect: "postgres",
		query: async (text: string) => {
			sent.push(text);
			return { rows: [] };
		},
		session: (run) =>
			run(async (text) => {
				sent.push(text);
				const answer = reply(text);
				if (answer instanceof Error) throw answer;
				return {
					rows: answer.rows,
					fields: answer.fields.map((name) => ({ name })),
				};
			}),
	};
	return { executor, sent };
};

/** The pid probe and the bookkeeping statements every run issues. */
const houseKeeping = (text: string): FakeReply | null => {
	if (text === "select pg_backend_pid() as pid") {
		return { rows: [{ pid: 4242 }], fields: ["pid"] };
	}
	if (
		text.startsWith("begin") ||
		text.startsWith("set local") ||
		text.startsWith("commit") ||
		text.startsWith("rollback") ||
		text.startsWith("declare") ||
		text.startsWith("close")
	) {
		return { rows: [], fields: [] };
	}
	return null;
};

const request = (overrides: Partial<QueryRequest> = {}): QueryRequest => ({
	sql: "select 1",
	runId: "run-abcdef12",
	...overrides,
});

/** Assert the run rejected, and hand back the error for code assertions. */
const runRejection = async (
	run: () => Promise<unknown>,
): Promise<StudioDatabaseError> => {
	try {
		await run();
	} catch (cause) {
		if (cause instanceof StudioDatabaseError) return cause;
		throw cause;
	}
	throw new Error("expected the run to reject, but it resolved");
};

describe("console runs", () => {
	it("refuses more statements than one run may carry, before connecting", async () => {
		const { executor, sent } = fakeExecutor(() => ({ rows: [], fields: [] }));
		const sql = Array.from(
			{ length: QUERY_STATEMENTS_MAX + 1 },
			(_, index) => `select ${index}`,
		).join(";\n");

		const error = await runRejection(() =>
			runQuery({
				executor,
				request: request({ sql }),
				signal: new AbortController().signal,
			}),
		);

		expect(error.code).toBe("too_many_statements");
		expect(error.message).toContain(`${QUERY_STATEMENTS_MAX + 1}`);
		// Nothing was sent and no connection was taken: a run that cannot
		// legally finish must not occupy one.
		expect(sent).toEqual([]);
	});

	it("refuses a write by keyword and index, before anything is sent", async () => {
		const { executor, sent } = fakeExecutor(() => ({ rows: [], fields: [] }));

		const error = await runRejection(() =>
			runQuery({
				executor,
				request: request({
					sql: "select 1;\nselect 2;\nupdate app_notes set title = 'x'",
				}),
				signal: new AbortController().signal,
			}),
		);

		expect(error.code).toBe("write_statement");
		expect(error.message).toContain("statement 3");
		expect(error.message).toContain("UPDATE");
		expect(error.statement).toEqual({ index: 2, startLine: 3, endLine: 3 });
		expect(sent).toEqual([]);
	});

	it("runs statements in one read-only transaction with a per-statement budget", async () => {
		const { executor, sent } = fakeExecutor((text) => {
			const house = houseKeeping(text);
			if (house !== null) return house;
			return {
				rows: [{ id: 1, title: "alpha" }],
				fields: ["id", "title"],
			};
		});

		const result = await runQuery({
			executor,
			request: request({ sql: "select 1;\n-- nothing here\n" }),
			signal: new AbortController().signal,
		});

		expect(sent).toEqual([
			"begin read only",
			`set local statement_timeout = ${QUERY_TIMEOUT_MS_DEFAULT}`,
			"select pg_backend_pid() as pid",
			'declare "senly_studio_cursor" no scroll cursor for select 1',
			`fetch forward ${QUERY_ROWS_MAX + 1} from "senly_studio_cursor"`,
			'close "senly_studio_cursor"',
			"commit",
		]);

		expect(result.statements.map((statement) => statement.kind)).toEqual([
			"rows",
			"empty",
		]);
		expect(result.statements[0]).toMatchObject({
			index: 0,
			sql: "select 1",
			startLine: 1,
			endLine: 1,
			columns: ["id", "title"],
			rows: [[1, "alpha"]],
			rowCount: 1,
			truncated: false,
		});
		// A comment-only statement keeps its slot so the indexes line up with
		// the document, and never reaches the database.
		expect(result.statements[1]).toMatchObject({
			index: 1,
			kind: "empty",
			columns: [],
			rows: [],
			rowCount: 0,
		});
	});

	it("caps rows at the limit and reports that more existed", async () => {
		const { executor } = fakeExecutor((text) => {
			const house = houseKeeping(text);
			if (house !== null) return house;
			// The runner asks for limit + 1; the extra row is how it knows.
			return {
				rows: Array.from({ length: 4 }, (_, index) => ({ n: index })),
				fields: ["n"],
			};
		});

		const result = await runQuery({
			executor,
			request: request({
				sql: "select n from generate_series(1, 99) n",
				rowLimit: 3,
			}),
			signal: new AbortController().signal,
		});

		expect(result.statements[0]).toMatchObject({
			rows: [[0], [1], [2]],
			rowCount: 3,
			truncated: true,
		});
	});

	it("clamps the requested timeout to the ceiling", async () => {
		const { executor, sent } = fakeExecutor((text) => {
			const house = houseKeeping(text);
			return house ?? { rows: [], fields: ["n"] };
		});

		await runQuery({
			executor,
			// The wire schema refuses this; an in-process caller cannot widen it.
			request: request({ timeoutMs: QUERY_TIMEOUT_MS_MAX * 3 }),
			signal: new AbortController().signal,
		});

		expect(sent).toContain(
			`set local statement_timeout = ${QUERY_TIMEOUT_MS_MAX}`,
		);
	});

	it("rolls back, names the failing statement, and sends no more", async () => {
		const { executor, sent } = fakeExecutor((text) => {
			const house = houseKeeping(text);
			if (house !== null) return house;
			return text.includes("second")
				? new Error('relation "second" does not exist\nLINE 1: …')
				: { rows: [], fields: ["n"] };
		});

		const error = await runRejection(() =>
			runQuery({
				executor,
				request: request({
					sql: "select 1 as n;\nselect * from second;\nselect 3 as n",
				}),
				signal: new AbortController().signal,
			}),
		);

		expect(error.code).toBe("query_failed");
		expect(error.message).toBe(
			'statement 2 of 3 failed: relation "second" does not exist',
		);
		expect(error.statement).toEqual({ index: 1, startLine: 2, endLine: 2 });
		expect(sent).toContain("rollback");
		expect(sent).not.toContain("commit");
		// Statement 3 was never declared: the run stops at the failure.
		expect(sent.some((text) => text.includes("select 3 as n"))).toBe(false);
	});

	it("reports a cancelled run as cancelled, not as a timeout", async () => {
		const controller = new AbortController();
		const { executor } = fakeExecutor((text) => {
			const house = houseKeeping(text);
			if (house !== null) return house;
			// What postgres answers a cancelled backend — the same SQLSTATE a
			// blown statement_timeout raises.
			controller.abort();
			const cancelled = new Error("canceling statement due to user request");
			return Object.assign(cancelled, { code: "57014" });
		});

		const error = await runRejection(() =>
			runQuery({
				executor,
				request: request({ sql: "select pg_sleep(30)" }),
				signal: controller.signal,
			}),
		);

		expect(error.code).toBe("cancelled");
		expect(error.message).toContain("cancelled");
	});
});
```

Add to the file's import block:

```ts
import {
	QUERY_ROWS_MAX,
	QUERY_SQL_MAX_CHARS,
	QUERY_STATEMENTS_MAX,
	QUERY_TIMEOUT_MS_DEFAULT,
	QUERY_TIMEOUT_MS_MAX,
	queryRequestSchema,
} from "../src/lanes/database/contract";
import type { QueryRequest } from "../src/lanes/database/contract";
import { StudioDatabaseError } from "../src/lanes/database/errors";
import type { SqlExecutor } from "../src/lanes/database/executor";
import {
	classifyStatement,
	leadingKeyword,
	runQuery,
	splitStatements,
} from "../src/lanes/database/run";
```

- [x] **Step 2: Run it and watch it fail**

Run, from `packages/studio`:

```bash
bunx vitest run --config ../../vitest.config.ts tests/database-run.test.ts
```

Expected: FAIL — `runQuery is not exported by ../src/lanes/database/run`, and at
type-check `Object literal may only specify known properties, and 'session' does
not exist in type 'SqlExecutor'`.

- [x] **Step 3: Give the executor a session**

In `packages/studio/src/lanes/database/executor.ts`. Replace `SqlExecutor`
(`:21-25`) and `QueryRows` (`:30`):

```ts
export type SqlExecutor = {
	dialect: "postgres";
	/** One statement, in its own read-only transaction. */
	query<T>(text: string, params: readonly unknown[]): Promise<{ rows: T[] }>;
	/**
	 * Pin one connection for the whole callback and open NO transaction: the
	 * caller owns it. This is what the SQL console runs on — several statements
	 * inside one `begin read only`, a backend pid to cancel, and a cursor that
	 * still exists on the next statement. Driver failures that escape the
	 * callback are translated the same way `query`'s are.
	 */
	session<T>(run: (statement: SqlStatement) => Promise<T>): Promise<T>;
	close?(): Promise<void>;
};

/** What a statement on a pinned connection answers. */
export type SqlStatementResult = {
	/** One object per row, keyed by output column name. */
	rows: Record<string, unknown>[];
	/** Column names in output order; empty when the driver reports none. */
	fields: readonly { name: string }[];
};

export type SqlStatement = (
	text: string,
	params: readonly unknown[],
) => Promise<SqlStatementResult>;

type QueryRows = {
	rows?: unknown[];
	/** `pg` reports output columns here; kysely's connection does not. */
	fields?: readonly { name: string }[];
};
```

Then replace `poolExecutor`, `kyselyExecutor` and `dialectExecutor`
(`:163-224`) so all three share one builder. `readOnly` (`:131-161`) is
unchanged.

```ts
const asStatement =
	(run: RunStatement): SqlStatement =>
	async (text, params) => {
		const result = await run(text, params);
		return {
			// SAFETY: a driver row is an object keyed by output column name — the
			// same view `readRows` takes with `query<Record<string, unknown>>`.
			rows: (result.rows ?? []) as Record<string, unknown>[],
			fields: result.fields ?? [],
		};
	};

/**
 * Both capabilities over one connection provider. `query` keeps its
 * one-statement-one-transaction contract; `session` hands the pinned connection
 * to the caller and translates whatever escapes.
 */
const executorOver = (
	withConnection: WithConnection,
	timeoutMs: number,
): SqlExecutor => ({
	dialect: "postgres",
	query: readOnly(withConnection, timeoutMs),
	session: async (run) => {
		try {
			return await withConnection((statement) => run(asStatement(statement)));
		} catch (error) {
			throw toDatabaseError(error);
		}
	},
});

const poolExecutor = (pool: PgPoolLike, timeoutMs: number): SqlExecutor =>
	executorOver(async (run) => {
		const client = await pool.connect();
		try {
			return await run((text, params) => client.query(text, params));
		} finally {
			client.release();
		}
	}, timeoutMs);

const kyselyExecutor = (kysely: KyselyLike, timeoutMs: number): SqlExecutor =>
	executorOver(
		(run) =>
			// `connection()` pins one connection for the callback: without it the
			// transaction and the statement could land on different sessions.
			kysely
				.connection()
				.execute((connected) =>
					run((text, params) =>
						connected.executeQuery(compileRaw(text, params)),
					),
				),
		timeoutMs,
	);

const dialectExecutor = (
	dialect: DialectLike,
	timeoutMs: number,
): SqlExecutor => {
	const driver = dialect.createDriver();
	let started: Promise<void> | null = null;
	const start = (): Promise<void> =>
		(started ??= Promise.resolve(driver.init?.()).then(() => undefined));

	return {
		...executorOver(async (run) => {
			await start();
			const connection = await driver.acquireConnection();
			try {
				return await run((text, params) =>
					connection.executeQuery(compileRaw(text, params)),
				);
			} finally {
				await driver.releaseConnection(connection);
			}
		}, timeoutMs),
		// The driver belongs to the lane, so the lane tears it down. Call this
		// at connector shutdown: a dialect built over a pool the app also uses
		// shares that pool, and kysely's driver ends it on destroy.
		close: async () => {
			if (started !== null) await driver.destroy?.();
		},
	};
};
```

Finally, extend the module header's fence paragraph (`:11-14`) — it currently
says "Every statement runs alone inside `begin read only`", which `session`
makes incomplete:

```
 * Every read runs inside `begin read only` with a `statement_timeout`, on one
 * connection: `query` gives one statement its own transaction, and `session`
 * pins the connection so the SQL console can run several inside one. That makes
 * both paths structurally incapable of writing — no flag to forget, no
 * allowlist to keep in sync — and bounds a careless filter to the lane's
 * budget.
```

- [x] **Step 4: Extract the cell encoder**

Create `packages/studio/src/lanes/database/cells.ts` by **moving**
`read.ts:168-205` verbatim — the `Buffer.from` base64 included; it is
pre-existing, `oxlint` does not flag it today, and rewriting a working encoder
is not this phase's work.

```ts
/**
 * Driver values to wire cells, shared by the row explorer and the SQL console
 * so a console result and an explorer page are byte-identical in shape.
 *
 * This cannot live in `contract.ts`: that module is imported by the browser
 * bundle and stays free of node APIs.
 */
import type { CellValue } from "./contract";

/**
 * Encode a driver value as the JSON-safe cell the contract describes. The
 * driver has already told us what a value is: `Date` for timestamps, a decimal
 * string for `numeric`, `bigint` or a string for `int8`, bytes for `bytea`,
 * parsed objects for `json`/`jsonb`.
 */
export const encodeCell = (value: unknown): CellValue => {
	if (value === null || value === undefined) return null;
	if (typeof value === "string" || typeof value === "boolean") return value;
	// NaN and ±Infinity (float8) have no JSON form; their text form does.
	if (typeof value === "number") {
		return Number.isFinite(value) ? value : String(value);
	}
	if (typeof value === "bigint") return value.toString();
	if (value instanceof Date) return value.toISOString();
	if (value instanceof Uint8Array) {
		return {
			$bytes: Buffer.from(
				value.buffer,
				value.byteOffset,
				value.byteLength,
			).toString("base64"),
			length: value.byteLength,
		};
	}
	if (Array.isArray(value)) return value.map(encodeCell);
	if (value instanceof Object) {
		const encoded: Record<string, CellValue> = {};
		for (const [key, nested] of Object.entries(value)) {
			encoded[key] = encodeCell(nested);
		}
		return encoded;
	}
	return String(value);
};

/** Milliseconds since `started`, to one decimal. */
export const elapsedSince = (started: number): number =>
	Math.round((performance.now() - started) * 10) / 10;
```

In `packages/studio/src/lanes/database/read.ts`, delete lines `168-205` (the
`encodeCell` doc block through `elapsedSince`) and add the import beside the
existing relative imports at `:11`:

```ts
import { encodeCell, elapsedSince } from "./cells";
```

`read.ts` keeps `CellValue` in its type imports only if something else there
still uses it; if `check-types` reports it unused, drop it from that import
list.

- [x] **Step 5: Implement the runner**

Append to `packages/studio/src/lanes/database/run.ts`. Add to its import block:

```ts
import * as z from "zod";

import {
	QUERY_ROWS_MAX,
	QUERY_STATEMENTS_MAX,
	QUERY_TIMEOUT_MS_DEFAULT,
	QUERY_TIMEOUT_MS_MAX,
} from "./contract";
import type {
	CellValue,
	QueryRequest,
	QueryResult,
	StatementKind,
	StatementLocation,
	StatementResult,
} from "./contract";
import { elapsedSince, encodeCell } from "./cells";
import { StudioDatabaseError, toDatabaseError } from "./errors";
import type { SqlExecutor, SqlStatement, SqlStatementResult } from "./executor";
```

```ts
/**
 * One cursor name for the whole run: each statement declares it, drains it and
 * closes it before the next one, so two statements never hold cursors at once.
 */
const CURSOR = '"senly_studio_cursor"';

const backendPidSchema = z.object({ pid: z.number().int() });

/** The run's own backend, or null when the driver answered something else. */
const backendPid = (result: SqlStatementResult): number | null => {
	const parsed = backendPidSchema.safeParse(result.rows[0]);
	return parsed.success ? parsed.data.pid : null;
};

/**
 * Column names in output order. `pg` reports them on `fields`; kysely's
 * connection returns rows only, so the first row's keys are the fallback.
 *
 * Known limitation: `pg` builds row objects, so two output columns with the
 * same name collapse to one key and the second repeats the first's value.
 * `fields` still reports both, so the column count is right. Fixing it needs
 * `rowMode: "array"`, which the shared executor shape cannot express.
 */
const columnsOf = (result: SqlStatementResult): string[] => {
	if (result.fields.length > 0) return result.fields.map((field) => field.name);
	const first = result.rows[0];
	return first === undefined ? [] : Object.keys(first);
};

const encodeRow = (
	row: Record<string, unknown>,
	columns: readonly string[],
): CellValue[] => columns.map((column) => encodeCell(row[column]));

const locate = (split: SplitStatement, index: number): StatementLocation => ({
	index,
	startLine: split.startLine,
	endLine: split.endLine,
});

/**
 * Rows come back through a cursor, not the bare statement.
 *
 * The cap has to bite without materializing the result: `select * from events`
 * would otherwise buffer every row in the connector before we threw them away.
 * The run is already inside a transaction, which is what `declare … cursor`
 * requires, so one `fetch forward <limit + 1>` reads at most one row past the
 * cap — and that row's existence IS how we know more rows existed. It is
 * dropped, never counted, and nothing beyond it is ever read.
 *
 * The statement text is interpolated because a cursor's query cannot be a bound
 * parameter. `splitStatements` has already stripped the trailing `;`, so the
 * interpolation cannot end the `declare`, and the text is the user's own SQL
 * running inside `begin read only` — there is nothing to inject that they could
 * not have typed directly.
 */
const rowsResult = async (input: {
	statement: SqlStatement;
	split: SplitStatement;
	index: number;
	rowLimit: number;
	started: number;
}): Promise<StatementResult> => {
	await input.statement(
		`declare ${CURSOR} no scroll cursor for ${input.split.sql}`,
		[],
	);
	try {
		const page = await input.statement(
			`fetch forward ${input.rowLimit + 1} from ${CURSOR}`,
			[],
		);
		const truncated = page.rows.length > input.rowLimit;
		const columns = columnsOf(page);
		const kept = truncated ? page.rows.slice(0, input.rowLimit) : page.rows;
		return {
			...locate(input.split, input.index),
			sql: input.split.sql,
			kind: "rows",
			columns,
			rows: kept.map((row) => encodeRow(row, columns)),
			rowCount: kept.length,
			truncated,
			tookMs: elapsedSince(input.started),
		};
	} finally {
		// A failed fetch has already aborted the transaction, so the close fails
		// too; the rollback is what actually releases the cursor.
		await input.statement(`close ${CURSOR}`, []).catch(() => undefined);
	}
};

const runStatement = async (input: {
	statement: SqlStatement;
	split: SplitStatement;
	index: number;
	kind: StatementKind;
	rowLimit: number;
}): Promise<StatementResult> => {
	const started = performance.now();
	if (input.kind === "empty") {
		return {
			...locate(input.split, input.index),
			sql: input.split.sql,
			kind: "empty",
			columns: [],
			rows: [],
			rowCount: 0,
			truncated: false,
			tookMs: elapsedSince(started),
		};
	}
	if (input.kind === "explain") {
		return explainResult({
			statement: input.statement,
			split: input.split,
			index: input.index,
			started,
		});
	}
	return rowsResult({
		statement: input.statement,
		split: input.split,
		index: input.index,
		rowLimit: input.rowLimit,
		started,
	});
};

/**
 * Cancel the run's own backend from a SECOND connection: the session's
 * connection is busy inside the statement being stopped, so the request has to
 * arrive out of band. `pg_cancel_backend` sends postgres' own cancel signal —
 * the statement ends with SQLSTATE 57014, the transaction rolls back, and the
 * pooled connection goes back usable.
 *
 * Destroying the client instead (data-peek's `release(true)`,
 * apps/desktop/src/main/query-tracker.ts:53-106) would also stop the statement,
 * but the pool belongs to the app Studio booted, not to Studio: dropping a
 * connection out from under it is a cost a read-only console has no right to
 * impose. The cancelling connection comes from that same pool, so it runs as
 * the same role and needs no `pg_signal_backend` grant.
 */
const cancelBackend = async (
	executor: SqlExecutor,
	pid: number | null,
): Promise<void> => {
	if (pid === null) return;
	// Best effort by design: the run's own error path is what answers the
	// caller, and `statement_timeout` is the backstop if this never lands.
	await executor
		.query("select pg_cancel_backend($1)", [pid])
		.catch(() => undefined);
};

/**
 * A cancelled statement and one that blew `statement_timeout` both arrive as
 * SQLSTATE 57014, so `toDatabaseError` reports both as `timeout`. The run's own
 * signal is the discriminator: only `/cancel` for THIS runId aborts it. A
 * cancel landing in the same millisecond as the timeout reads as a cancel — the
 * caller asked for one and got one.
 */
const asRunError = (
	cause: unknown,
	at: StatementLocation,
	total: number,
	signal: AbortSignal,
): StudioDatabaseError => {
	if (signal.aborted) {
		return new StudioDatabaseError(
			"cancelled",
			`the run was cancelled during statement ${at.index + 1} of ${total}.`,
			at,
		);
	}
	const mapped = toDatabaseError(cause);
	return new StudioDatabaseError(
		mapped.code,
		`statement ${at.index + 1} of ${total} failed: ${mapped.message}`,
		at,
	);
};

/**
 * Run a console document: every statement sequentially, on one pinned
 * connection, inside one `begin read only`.
 *
 * `statement_timeout` is per statement, so one `set local` after `begin` gives
 * each statement its own budget and still reverts with the transaction. A
 * failure rolls the whole run back and rejects with the failing statement's
 * index and lines: `queryResultSchema` has no error channel, so there is no
 * partial result to return.
 */
export const runQuery = async (input: {
	executor: SqlExecutor;
	request: QueryRequest;
	signal: AbortSignal;
}): Promise<QueryResult> => {
	const statements = splitStatements(input.request.sql);
	if (statements.length > QUERY_STATEMENTS_MAX) {
		throw new StudioDatabaseError(
			"too_many_statements",
			`this run holds ${statements.length} statements; the console runs at most ${QUERY_STATEMENTS_MAX} at a time.`,
		);
	}

	const classes = statements.map(classifyStatement);
	const refused = classes.indexOf("write");
	if (refused !== -1) {
		const split = statements[refused];
		const keyword = leadingKeyword(split?.sql ?? "");
		throw new StudioDatabaseError(
			"write_statement",
			`statement ${refused + 1} starts with \`${keyword === "" ? "?" : keyword}\`; the SQL console runs SELECT and EXPLAIN only in this phase.`,
			split === undefined ? null : locate(split, refused),
		);
	}

	// `write` is gone, so every remaining class is already a wire kind. The
	// fallback arm is unreachable; it exists so the narrowing needs no
	// assertion, which `require-safety-comment-for-type-assertion` would
	// otherwise want justified.
	const kinds: StatementKind[] = classes.map((kind) =>
		kind === "write" ? "empty" : kind,
	);

	const budget = Math.max(
		1,
		Math.floor(
			Math.min(
				input.request.timeoutMs ?? QUERY_TIMEOUT_MS_DEFAULT,
				QUERY_TIMEOUT_MS_MAX,
			),
		),
	);
	const rowLimit = Math.min(
		input.request.rowLimit ?? QUERY_ROWS_MAX,
		QUERY_ROWS_MAX,
	);
	const startedAll = performance.now();

	const done = await input.executor.session(async (statement) => {
		const results: StatementResult[] = [];
		await statement("begin read only", []);
		try {
			// `set local` reverts with the transaction, so the budget never leaks
			// onto a pooled connection the app reuses.
			await statement(`set local statement_timeout = ${budget}`, []);
			const pid = backendPid(
				await statement("select pg_backend_pid() as pid", []),
			);
			const onAbort = (): void => {
				void cancelBackend(input.executor, pid);
			};
			input.signal.addEventListener("abort", onAbort, { once: true });

			try {
				for (const [index, split] of statements.entries()) {
					const at = locate(split, index);
					if (input.signal.aborted) {
						throw new StudioDatabaseError(
							"cancelled",
							`the run was cancelled before statement ${index + 1} of ${statements.length}.`,
							at,
						);
					}
					try {
						results.push(
							await runStatement({
								statement,
								split,
								index,
								kind: kinds[index] ?? "empty",
								rowLimit,
							}),
						);
					} catch (cause) {
						throw asRunError(cause, at, statements.length, input.signal);
					}
				}
			} finally {
				input.signal.removeEventListener("abort", onAbort);
			}

			await statement("commit", []);
			return results;
		} catch (cause) {
			await statement("rollback", []).catch(() => undefined);
			throw cause;
		}
	});

	return { statements: done, totalMs: elapsedSince(startedAll) };
};
```

`runStatement` takes the wire's `StatementKind`, which is why `classes` is
mapped to `kinds` above rather than passed straight in: `classifyStatement`
returns `StatementClass`, and `"write"` is the one member the wire has no room
for. It has already been refused by then, so the mapping's `"write"` arm never
runs — and writing it out is cheaper than an assertion with a `SAFETY:` comment
nobody can check.

- [x] **Step 6: Run the pure tests**

Run, from `packages/studio`:

```bash
bunx vitest run --config ../../vitest.config.ts tests/database-run.test.ts
```

Expected: 16 passed.

- [x] **Step 7: Write the real-Postgres cases**

Append to `packages/studio/tests/database-lane.test.ts`. These need Docker: the
read-only fence, `statement_timeout` and `pg_cancel_backend` are all server
behaviours, and they are exactly the behaviours the console's safety rests on.

```ts
describe.skipIf(skip !== null)("studio sql console (real PostgreSQL)", () => {
	let kit: TestDatabase;
	let executor: SqlExecutor;

	beforeAll(async () => {
		kit = await createTestDatabase();
		await kit.pool.query(`create table console_notes (
			id bigint generated always as identity primary key,
			title text not null
		)`);
		await kit.pool.query(
			"insert into console_notes (title) select 'n' || g from generate_series(1, 20) g",
		);
		executor = resolveSqlExecutor(kit.pool);
	});

	afterAll(async () => {
		await executor.close?.();
		await kit?.teardown();
	});

	const run = (overrides: Partial<QueryRequest>, signal?: AbortSignal) =>
		runQuery({
			executor,
			request: { sql: "select 1", runId: "run-abcdef12", ...overrides },
			signal: signal ?? new AbortController().signal,
		});

	it("runs a two-statement document in one read-only transaction", async () => {
		const result = await run({
			sql: "select count(*)::int as total from console_notes;\nselect title from console_notes order by id limit 2",
		});

		expect(result.statements).toHaveLength(2);
		expect(result.statements[0]).toMatchObject({
			index: 0,
			kind: "rows",
			columns: ["total"],
			rows: [[20]],
			truncated: false,
		});
		expect(result.statements[1]).toMatchObject({
			index: 1,
			columns: ["title"],
			rows: [["n1"], ["n2"]],
		});
		expect(result.totalMs).toBeGreaterThanOrEqual(0);

		// The budget left with the transaction: the next checkout is clean.
		const after = await kit.pool.query("show statement_timeout");
		expect(after.rows[0]?.statement_timeout).toBe("0");
	});

	it("caps rows at the requested limit and marks the page truncated", async () => {
		const result = await run({
			sql: "select id from console_notes order by id",
			rowLimit: 5,
		});

		expect(result.statements[0]).toMatchObject({
			rowCount: 5,
			truncated: true,
		});
		expect(result.statements[0]?.rows).toHaveLength(5);
	});

	it("refuses a write before sending it, and postgres refuses one anyway", async () => {
		const refused = await rejection(() =>
			run({ sql: "select 1;\nupdate console_notes set title = 'x'" }),
		);
		expect(refused.code).toBe("write_statement");
		expect(refused.statement).toEqual({ index: 1, startLine: 2, endLine: 2 });

		// The fence the refusal is only a message for: bypass the classifier
		// entirely and postgres still refuses, with 25006.
		const fenced = await rejection(() =>
			executor.session(async (statement) => {
				await statement("begin read only", []);
				return statement("update console_notes set title = 'x'", []);
			}),
		);
		expect(fenced.code).toBe("query_failed");
		expect(fenced.message).toContain("read-only transaction");

		// And nothing changed.
		const rows = await kit.pool.query(
			"select count(*)::int as n from console_notes where title = 'x'",
		);
		expect(rows.rows[0]?.n).toBe(0);
	});

	it("reports a blown statement timeout as timeout", async () => {
		const error = await rejection(() =>
			run({ sql: "select pg_sleep(5)", timeoutMs: 150 }),
		);

		expect(error.code).toBe("timeout");
		expect(error.statement).toEqual({ index: 0, startLine: 1, endLine: 1 });
	});

	it("cancels a running statement through pg_cancel_backend", async () => {
		const controller = new AbortController();
		// Long enough that only the cancel can end it inside the budget.
		const pending = run(
			{ sql: "select pg_sleep(20)", timeoutMs: 30_000 },
			controller.signal,
		);
		// The statement has to be in flight before the signal is worth sending.
		await new Promise((resolve) => setTimeout(resolve, 250));
		controller.abort();

		const error = await rejection(() => pending);
		expect(error.code).toBe("cancelled");

		// The connection went back to the pool usable, which is the whole
		// reason the cancel is a signal and not a destroyed client.
		const after = await executor.query<{ ok: number }>("select 1 as ok", []);
		expect(after.rows[0]?.ok).toBe(1);
	});
});
```

Add to that file's imports:

```ts
import type { QueryRequest } from "../src/lanes/database/contract";
import type { SqlExecutor } from "../src/lanes/database/executor";
import { runQuery } from "../src/lanes/database/run";
```

`rejection` and `skip` already exist in this file (`:32`, `:83-93`); `afterAll`
and `beforeAll` are already imported (`:11`).

- [x] **Step 8: Run the real-Postgres cases**

Docker is required, and this machine's shell session may predate the user's
`docker` group membership — run through `newgrp` with piped stdin, as
`apps/studio-fixture/README.md` records:

```bash
cd packages/studio && printf '%s\n' 'bunx vitest run --config ../../vitest.config.ts tests/database-lane.test.ts' | newgrp docker
```

Expected: 5 passed in the `studio sql console (real PostgreSQL)` describe (the
file's other describes run too). If the console describe reports **skipped**,
Docker is not reachable and this task is not verified — start Docker rather than
accepting the skip. A skipped suite is not a pass.

- [x] **Step 9: Commit**

```bash
git add packages/studio/src/lanes/database/executor.ts packages/studio/src/lanes/database/cells.ts packages/studio/src/lanes/database/read.ts packages/studio/src/lanes/database/run.ts packages/studio/tests/database-run.test.ts packages/studio/tests/database-lane.test.ts
git commit -m "feat(studio): run read-only console queries on a pinned session"
```

---

### Task 3: EXPLAIN parsing

**Where the payload comes from, and why it is parsed rather than asserted**

data-peek runs `EXPLAIN (ANALYZE, COSTS, VERBOSE, BUFFERS, FORMAT JSON) <sql>`
and reads `res.rows[0]['QUERY PLAN']`
(`/tmp/data-peek/apps/desktop/src/main/adapters/postgres-adapter.ts:853-864`).
This lane does **not** rewrite the user's SQL: the console sends what the editor
sent, and the UI composes `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) <selection>`
when the user presses the explain action. So the payload arriving at
`parseExplainJson` is whatever the driver put in the first column of the first
row — parsed json for a `json`-typed `QUERY PLAN`, a plain string for text
output, and anything at all if a future postgres reshapes it.

That makes it an I/O boundary, and it is decoded with zod rather than asserted:
`no-unknown-parameters` exempts a function that hands its own `unknown`
parameter straight to a decoder
(`tools/oxlint/anti-slop/shared/decoded-parameters.ts:5-16`), and
`require-safety-comment-for-type-assertion` never fires because there is no
assertion.

**What happens when it is not a plan**

`parseExplainJson` throws `StudioDatabaseError("query_failed", …)`. The runner
catches that one call and **downgrades** the statement to `kind: "rows"` with
the driver's own columns and rows — so a user who typed `explain select 1`
without `format json` sees the text plan psql would print, instead of an error
about a shape they never asked for. `kind: "explain"` therefore always means
"the single cell is a validated node array", which is the guarantee
`DraftResultsSlice` renders against.

**Files:**

- Modify: `packages/studio/src/lanes/database/run.ts` (append; `runStatement`
  from Task 2 already calls `explainResult`)
- Test: `packages/studio/tests/database-run.test.ts` (append),
  `packages/studio/tests/database-lane.test.ts` (append)

**Interfaces:**

- Consumes (Task 1): `ExplainNode` from `./contract`. Consumes (Task 2):
  `SqlStatement`, `SqlStatementResult`, `columnsOf`, `encodeRow`, `locate`,
  `elapsedSince`, `SplitStatement`.
- Produces:

```ts
export const parseExplainJson: (payload: unknown) => ExplainNode[];
// and the internal `explainResult` that Task 2's `runStatement` calls:
const explainResult: (input: {
	statement: SqlStatement;
	split: SplitStatement;
	index: number;
	started: number;
}) => Promise<StatementResult>;
```

- Consumed by: `DraftResultsSlice`, which validates
  `z.array(explainNodeSchema).safeParse(statement.rows[0][0])` and renders
  `<ExplainTree nodes={…} />`.

- [x] **Step 1: Write the failing test**

Append to `packages/studio/tests/database-run.test.ts`.

```ts
/** A plan node exactly as postgres' FORMAT JSON writes it. */
const seqScan = {
	"Node Type": "Seq Scan",
	"Relation Name": "console_notes",
	Alias: "n",
	"Total Cost": 22.7,
	"Plan Rows": 20,
	Filter: "(title = 'n1'::text)",
};

describe("explain plans", () => {
	it("reads a plain FORMAT JSON plan with no actual rows", () => {
		const nodes = parseExplainJson([{ Plan: seqScan }]);

		expect(nodes).toEqual([
			{
				label: "Seq Scan on console_notes n",
				costTotal: 22.7,
				rowsPlanned: 20,
				rowsActual: null,
				actualMs: null,
				detail: ["Filter: (title = 'n1'::text)"],
				children: [],
			},
		]);
	});

	it("reads an ANALYZE plan and multiplies node time by its loops", () => {
		const nodes = parseExplainJson([
			{
				Plan: {
					"Node Type": "Index Scan",
					"Index Name": "console_notes_pkey",
					"Relation Name": "console_notes",
					Alias: "console_notes",
					"Total Cost": 8.3,
					"Plan Rows": 1,
					"Actual Rows": 2,
					"Actual Total Time": 0.25,
					"Actual Loops": 4,
					"Index Cond": "(id = 1)",
					"Rows Removed by Filter": 3,
					"Shared Hit Blocks": 12,
					"Shared Read Blocks": 1,
				},
				"Planning Time": 0.181,
				"Execution Time": 4.5,
			},
		]);

		expect(nodes[0]).toMatchObject({
			label: "Index Scan using console_notes_pkey on console_notes",
			costTotal: 8.3,
			rowsPlanned: 1,
			// Per-loop, exactly as postgres reports it.
			rowsActual: 2,
			// Inclusive wall time: 0.25ms per loop across 4 loops.
			actualMs: 1,
		});
		expect(nodes[0]?.detail).toEqual([
			"Index Cond: (id = 1)",
			"Rows Removed by Filter: 3",
			"Loops: 4",
			"Buffers: shared hit=12 read=1",
			"Planning Time: 0.181 ms",
			"Execution Time: 4.5 ms",
		]);
	});

	it("nests child plans", () => {
		const nodes = parseExplainJson([
			{
				Plan: {
					"Node Type": "Hash Join",
					"Join Type": "Inner",
					"Total Cost": 40,
					"Hash Cond": "(a.id = b.id)",
					Plans: [
						seqScan,
						{
							"Node Type": "Hash",
							Plans: [{ "Node Type": "Seq Scan", "Relation Name": "other" }],
						},
					],
				},
			},
		]);

		const root = nodes[0];
		expect(root?.label).toBe("Hash Join");
		expect(root?.detail).toEqual([
			"Join Type: Inner",
			"Hash Cond: (a.id = b.id)",
		]);
		expect(root?.children.map((child) => child.label)).toEqual([
			"Seq Scan on console_notes n",
			"Hash",
		]);
		expect(root?.children[1]?.children[0]?.label).toBe("Seq Scan on other");
	});

	it("refuses a payload that is not a plan", () => {
		// What text-format EXPLAIN puts in the column, and three other shapes.
		for (const payload of [
			"Seq Scan on console_notes  (cost=0.00..22.70 rows=20 width=8)",
			null,
			[],
			[{ NotAPlan: true }],
			{ Plan: { "Node Type": "Seq Scan" } },
		]) {
			const error = (() => {
				try {
					parseExplainJson(payload);
				} catch (cause) {
					if (cause instanceof StudioDatabaseError) return cause;
					throw cause;
				}
				throw new Error(`expected a rejection for ${JSON.stringify(payload)}`);
			})();
			expect(error.code).toBe("query_failed");
		}
	});
});
```

Add `parseExplainJson` to the file's `run` import.

- [x] **Step 2: Run it and watch it fail**

Run, from `packages/studio`:

```bash
bunx vitest run --config ../../vitest.config.ts tests/database-run.test.ts
```

Expected: FAIL — `parseExplainJson is not exported by
../src/lanes/database/run`.

- [x] **Step 3: Implement the parser**

Append to `packages/studio/src/lanes/database/run.ts`. `ExplainNode` joins the
type import from `./contract`.

```ts
/**
 * A postgres plan node as `FORMAT JSON` writes it. Only the keys the tree shows
 * are declared; zod drops the rest, which is what keeps a postgres upgrade that
 * adds a key from breaking the console.
 */
type ExplainPlan = {
	"Node Type": string;
	"Relation Name"?: string;
	Alias?: string;
	"Index Name"?: string;
	"Join Type"?: string;
	"Total Cost"?: number;
	"Plan Rows"?: number;
	"Actual Rows"?: number;
	"Actual Total Time"?: number;
	"Actual Loops"?: number;
	Filter?: string;
	"Index Cond"?: string;
	"Recheck Cond"?: string;
	"Hash Cond"?: string;
	"Join Filter"?: string;
	"Rows Removed by Filter"?: number;
	"Sort Key"?: string[];
	"Group Key"?: string[];
	"Shared Hit Blocks"?: number;
	"Shared Read Blocks"?: number;
	Plans?: ExplainPlan[];
};

const explainPlanSchema: z.ZodType<ExplainPlan> = z.lazy(() =>
	z.object({
		"Node Type": z.string(),
		"Relation Name": z.string().optional(),
		Alias: z.string().optional(),
		"Index Name": z.string().optional(),
		"Join Type": z.string().optional(),
		"Total Cost": z.number().optional(),
		"Plan Rows": z.number().optional(),
		"Actual Rows": z.number().optional(),
		"Actual Total Time": z.number().optional(),
		"Actual Loops": z.number().optional(),
		Filter: z.string().optional(),
		"Index Cond": z.string().optional(),
		"Recheck Cond": z.string().optional(),
		"Hash Cond": z.string().optional(),
		"Join Filter": z.string().optional(),
		"Rows Removed by Filter": z.number().optional(),
		"Sort Key": z.array(z.string()).optional(),
		"Group Key": z.array(z.string()).optional(),
		"Shared Hit Blocks": z.number().optional(),
		"Shared Read Blocks": z.number().optional(),
		Plans: z.array(explainPlanSchema).optional(),
	}),
);

/** `EXPLAIN (FORMAT JSON)` answers an array with one entry per plan. */
const explainPayloadSchema = z
	.array(
		z.object({
			Plan: explainPlanSchema,
			"Planning Time": z.number().optional(),
			"Execution Time": z.number().optional(),
		}),
	)
	.min(1);

/** `Seq Scan on customers c`, `Index Scan using customers_pkey on customers`. */
const explainLabel = (plan: ExplainPlan): string => {
	const parts = [plan["Node Type"]];
	if (plan["Index Name"] !== undefined)
		parts.push(`using ${plan["Index Name"]}`);
	if (plan["Relation Name"] !== undefined)
		parts.push(`on ${plan["Relation Name"]}`);
	// The alias only earns a word when it is not the table's own name.
	if (plan.Alias !== undefined && plan.Alias !== plan["Relation Name"]) {
		parts.push(plan.Alias);
	}
	return parts.join(" ");
};

const explainDetail = (plan: ExplainPlan): string[] => {
	const lines: string[] = [];
	const push = (label: string, value: string | number | undefined): void => {
		if (value !== undefined) lines.push(`${label}: ${value}`);
	};

	push("Join Type", plan["Join Type"]);
	push("Index Cond", plan["Index Cond"]);
	push("Recheck Cond", plan["Recheck Cond"]);
	push("Hash Cond", plan["Hash Cond"]);
	push("Join Filter", plan["Join Filter"]);
	push("Filter", plan.Filter);
	push("Rows Removed by Filter", plan["Rows Removed by Filter"]);
	push("Sort Key", plan["Sort Key"]?.join(", "));
	push("Group Key", plan["Group Key"]?.join(", "));
	// Loops only matter when there is more than one; `actualMs` already carries
	// the multiplication, so this line is what lets a reader undo it.
	const loops = plan["Actual Loops"];
	if (loops !== undefined && loops > 1) lines.push(`Loops: ${loops}`);

	const hit = plan["Shared Hit Blocks"];
	const read = plan["Shared Read Blocks"];
	if (hit !== undefined || read !== undefined) {
		lines.push(`Buffers: shared hit=${hit ?? 0} read=${read ?? 0}`);
	}
	return lines;
};

const toExplainNode = (plan: ExplainPlan): ExplainNode => {
	const perLoop = plan["Actual Total Time"];
	return {
		label: explainLabel(plan),
		costTotal: plan["Total Cost"] ?? null,
		rowsPlanned: plan["Plan Rows"] ?? null,
		rowsActual: plan["Actual Rows"] ?? null,
		// Inclusive wall time: postgres reports per-loop time, and a node inside
		// a nested loop ran once per loop.
		actualMs:
			perLoop === undefined ? null : perLoop * (plan["Actual Loops"] ?? 1),
		detail: explainDetail(plan),
		children: (plan.Plans ?? []).map(toExplainNode),
	};
};

/**
 * Turn `EXPLAIN (… FORMAT JSON)` output into the tree the UI renders.
 *
 * The payload is whatever the driver put in the plan column, so it is decoded
 * at this boundary rather than asserted. A payload that is not a plan — text
 * output, an empty array, a future reshape — rejects; `explainResult` catches
 * that and hands back the driver's own rows instead, so `kind: "explain"`
 * always means the cell holds a validated node array.
 */
export const parseExplainJson = (payload: unknown): ExplainNode[] => {
	const parsed = explainPayloadSchema.safeParse(payload);
	if (!parsed.success) {
		throw new StudioDatabaseError(
			"query_failed",
			"this EXPLAIN did not return a JSON plan; add `format json` to see it as a tree.",
		);
	}
	return parsed.data.map((entry) => {
		const node = toExplainNode(entry.Plan);
		// Whole-statement timings have no node of their own, and the root is
		// where a reader looks for them.
		if (entry["Planning Time"] !== undefined) {
			node.detail.push(`Planning Time: ${entry["Planning Time"]} ms`);
		}
		if (entry["Execution Time"] !== undefined) {
			node.detail.push(`Execution Time: ${entry["Execution Time"]} ms`);
		}
		return node;
	});
};

/**
 * An EXPLAIN statement: one row, one cell, the normalized plan.
 *
 * `statementResultSchema` has no plan field, so the tree rides in the cell —
 * `columns: ["plan"]`, `rows: [[nodes]]` — and the UI validates it with the
 * contract's own `explainNodeSchema`. `ExplainNode` is JSON-shaped, so it is a
 * `CellValue` without a cast.
 */
const explainResult = async (input: {
	statement: SqlStatement;
	split: SplitStatement;
	index: number;
	started: number;
}): Promise<StatementResult> => {
	const result = await input.statement(input.split.sql, []);
	const columns = columnsOf(result);
	const column = columns[0];
	const payload = column === undefined ? undefined : result.rows[0]?.[column];

	const at = locate(input.split, input.index);
	try {
		const nodes = parseExplainJson(payload);
		return {
			...at,
			sql: input.split.sql,
			kind: "explain",
			columns: ["plan"],
			rows: [[nodes]],
			rowCount: nodes.length,
			truncated: false,
			tookMs: elapsedSince(input.started),
		};
	} catch {
		// Text-format EXPLAIN. Hand back the plan the way psql prints it rather
		// than an error about a shape the user never asked for.
		return {
			...at,
			sql: input.split.sql,
			kind: "rows",
			columns,
			rows: result.rows.map((row) => encodeRow(row, columns)),
			rowCount: result.rows.length,
			truncated: false,
			tookMs: elapsedSince(input.started),
		};
	}
};
```

`explainResult` must be declared **above** `runStatement`, or hoisted as a
`const` before it — `runStatement` (Task 2, Step 5) calls it. Put the whole
explain block immediately before `runStatement` in the file.

- [x] **Step 4: Run the pure tests**

Run, from `packages/studio`:

```bash
bunx vitest run --config ../../vitest.config.ts tests/database-run.test.ts
```

Expected: 20 passed.

- [x] **Step 5: Prove it against a real plan**

Append inside the `studio sql console (real PostgreSQL)` describe added in
Task 2 — it already has `executor`, `kit` and `run`.

```ts
it("turns a real EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) into a tree", async () => {
	const result = await run({
		sql: "explain (analyze, buffers, format json) select count(*) from console_notes",
	});

	const statement = result.statements[0];
	expect(statement).toMatchObject({
		kind: "explain",
		columns: ["plan"],
		truncated: false,
	});

	const nodes = z.array(explainNodeSchema).parse(statement?.rows[0]?.[0]);
	expect(nodes).toHaveLength(1);
	// ANALYZE ran, so the measured fields are populated, and the tree
	// reaches the scan under the aggregate.
	expect(nodes[0]?.label).toContain("Aggregate");
	expect(nodes[0]?.actualMs).not.toBeNull();
	expect(nodes[0]?.rowsActual).toBe(1);
	expect(nodes[0]?.detail.join("\n")).toContain("Execution Time:");
	expect(nodes[0]?.children[0]?.label).toContain("console_notes");
});

it("falls back to the text plan when EXPLAIN is not asked for json", async () => {
	const result = await run({ sql: "explain select 1" });

	// No json plan to normalize, so the statement reports the driver's own
	// rows and the UI renders them as an ordinary grid.
	expect(result.statements[0]?.kind).toBe("rows");
	expect(result.statements[0]?.columns).toEqual(["QUERY PLAN"]);
});
```

Add to that file's imports:

```ts
import * as z from "zod";

import { explainNodeSchema } from "../src/lanes/database/contract";
```

- [x] **Step 6: Run the real-Postgres cases**

```bash
cd packages/studio && printf '%s\n' 'bunx vitest run --config ../../vitest.config.ts tests/database-lane.test.ts' | newgrp docker
```

Expected: 7 passed in the `studio sql console (real PostgreSQL)` describe. A
skipped describe is not a pass.

- [x] **Step 7: Commit**

```bash
git add packages/studio/src/lanes/database/run.ts packages/studio/tests/database-run.test.ts packages/studio/tests/database-lane.test.ts
git commit -m "feat(studio): parse postgres json explain plans into a tree"
```

---

### Task 4: The query and cancel routes, the lane, and what the journal records

**The journal decision, stated explicitly**

Today the journal records `at/lane/op/actor/outcome/status/method/path`, with
`path` deliberately `url.pathname` only — "a query string can carry a token"
(`journal.ts:30-31`) — and no request body anywhere. A SQL console makes that a
real choice rather than an omission, so:

**Decision: the journal records that a console run happened, and never its SQL
text. No change to `RpcJournalEntry`, no new field, no hash.**

Why:

- The journal is a record of what Studio _did to the instance_, not of what the
  developer _looked at_. Every entry is an rpc: which lane, which op, what came
  back. A read-only console does nothing to the instance — the whole phase runs
  inside `begin read only` — so the transport-level fact is the complete fact.
- SQL text is content, and content is what carries incidental secrets. A
  `where email = '…'` or a `where token = '…'` typed into the console would land
  in an append-only file in the developer's checkout. `.senly/` is gitignored
  (`.gitignore:40-42`), so it would not be committed by accident, but it would
  still be a plaintext file of query literals that nothing rotates and nothing
  expires. The journal's 8 MiB rotation (`journal.ts:16`) is sized for
  one-line-per-rpc bookkeeping, and 100 KB documents would make two generations
  hold minutes instead of weeks.
- A hash of the normalized SQL was considered and rejected for this phase: it
  buys "the same unknown query ran 40 times", which nothing in Studio reads, at
  the cost of a new field on an entry shape shared by four lanes.

What a reader of `rpc-audit.jsonl` **can** reconstruct: that `studio:dev` posted
to `/api/studio/database/query` at a given instant; whether the lane accepted it
(200), refused it as a write (403 `write_statement`), refused it as too long
(400 `too_many_statements`), timed out (504) or was cancelled (499); and every
`/api/studio/database/cancel` alongside, so a cancelled run is visible as a
pair. Ordering across lanes is preserved, so a console run interleaved with
domain writes is readable in sequence.

What they **cannot**: which tables were read, which columns, which literals,
how many rows came back, or whether two entries are the same query.

**When this must be revisited, and by whom.** The DML follow-up phase. Once a
console statement can change the database, "what did it change" is answerable
only from the statement text, and the journal becomes the only record of it.
That phase's spec owns the decision — including whether the text belongs in the
rpc journal at all or in a separate, rotated, opt-in statement log.

The `op` names need no `classifyRpc` change: `classifyRpc` already derives
`database.<segment>` from the pathname for anything under the lane prefix
(`connector.ts:210-214`), so `/api/studio/database/query` journals as
`database.query` and `/cancel` as `database.cancel`. Step 5's test asserts both
the op and the absence of the SQL.

**Why the body limit has to be raised for this lane**

`readBody` refuses anything past `DOMAIN_BODY_LIMIT_BYTES = 64 * 1024`
(`connector.ts:369`). `QUERY_SQL_MAX_CHARS` is 100_000 **characters**, and UTF-8
is up to 4 bytes per character, so a 64 KiB byte cap would refuse requests the
contract calls valid. The database lane gets its own limit of 512 KiB — past the
400 KB worst case plus json framing — and `readBody` takes the limit and the
lane name as parameters so its refusal message stays true for both callers.

**Files:**

- Modify: `packages/studio/src/lanes/database/index.ts` (imports `:9-16`,
  `DatabaseLane` `:26-35`, `createDatabaseLane` `:37-90`)
- Modify: `packages/studio/src/server/connector.ts` (imports `:8-13`, the
  database branch in `handle` `:292-300`, `DOMAIN_BODY_LIMIT_BYTES` `:369`,
  `readBody` `:380-422`, its call in `serveDomain` `:492`, `readDatabase`
  `:563-582`, `serveDatabase` `:584-658`)
- Test: `packages/studio/tests/database-routes.test.ts`

**Interfaces:**

- Consumes (Task 1): `queryRequestSchema`, `cancelRequestSchema`,
  `QueryRequest`, `QueryResult`, `CancelResult`, `DATABASE_ERROR_STATUS` with
  its three new codes, `StudioDatabaseError`'s third constructor parameter.
  Consumes (Task 2): `runQuery({ executor, request, signal })`.
- Produces:

```ts
// lanes/database/index.ts — DatabaseLane gains:
	query(request: QueryRequest): Promise<QueryResult>;
	cancel(runId: string): Promise<CancelResult>;
// server/connector.ts:
const DATABASE_BODY_LIMIT_BYTES = 512 * 1024;
const readBody: (request: IncomingMessage, limit: number, lane: string) => Promise<BodyRead>;
// routes:
POST /api/studio/database/query   body QueryRequest  -> QueryResult 200
POST /api/studio/database/cancel  body { runId }     -> { cancelled } 200
```

- Consumed by: the UI slices, through `POST /api/studio/database/query` and
  `/cancel` with the `x-studio-token` header every other lane call carries.

**Note for the implementer:** `connector.ts` is edited by more than one task in
this phase. Re-read it immediately before editing and anchor on the named
construct, not on the line numbers above.

- [x] **Step 1: Write the failing test**

Append to `packages/studio/tests/database-routes.test.ts`, and extend the file's
existing `stubLane` (`:105-111`) — `DatabaseLane`'s new members are required, so
the file will not type-check until it has them.

```ts
const QUERY_RESULT: QueryResult = {
	statements: [
		{
			index: 0,
			startLine: 1,
			endLine: 1,
			sql: "select 1 as n",
			kind: "rows",
			columns: ["n"],
			rows: [[1]],
			rowCount: 1,
			truncated: false,
			tookMs: 0.4,
		},
		{
			index: 1,
			startLine: 2,
			endLine: 2,
			sql: "select 2 as n",
			kind: "rows",
			columns: ["n"],
			rows: [[2]],
			rowCount: 1,
			truncated: false,
			tookMs: 0.3,
		},
	],
	totalMs: 1.2,
};
```

Replace `stubLane` with:

```ts
const stubLane: DatabaseLane = {
	schema: async () => answer(SNAPSHOT),
	rows: async (query: RowsQuery) => answer({ ...PAGE, offset: query.offset }),
	count: async () => answer(COUNT),
	query: async (request: QueryRequest) =>
		answer({
			...QUERY_RESULT,
			// Echo the sql back on the first statement so the test can prove the
			// parsed body reached the lane.
			statements: QUERY_RESULT.statements.map((statement, index) =>
				index === 0 ? { ...statement, sql: request.sql } : statement,
			),
		}),
	cancel: async (runId: string) =>
		answer({ cancelled: runId === "run-live0001" }),
	refresh: async () => answer(SNAPSHOT),
	close: async () => undefined,
};
```

Then the new cases:

```ts
describe("studio sql console routes", () => {
	let served: { url: string; token: string };

	beforeAll(async () => {
		served = await boot(stubLane);
	});

	const post = (path: string, body: unknown, init: RequestInit = {}) =>
		fetch(`${served.url}${DATABASE_LANE_BASE}${path}`, {
			method: "POST",
			headers: {
				"x-studio-token": served.token,
				"content-type": "application/json",
				...init.headers,
			},
			body: typeof body === "string" ? body : JSON.stringify(body),
			...init,
		});

	it("requires the pairing token and an allowed origin", async () => {
		const anonymous = await fetch(`${served.url}${DATABASE_LANE_BASE}/query`, {
			method: "POST",
			body: JSON.stringify({ sql: "select 1", runId: "run-abcdef12" }),
		});
		expect(anonymous.status).toBe(401);

		const foreign = await post(
			"/query",
			{ sql: "select 1", runId: "run-abcdef12" },
			{ headers: { origin: "https://evil.example" } },
		);
		expect(foreign.status).toBe(403);
		expect((await laneBody(foreign)).code).toBeUndefined();
	});

	it("answers POST only on the console routes, and still refuses POST on rows", async () => {
		const got = await fetch(`${served.url}${DATABASE_LANE_BASE}/query`, {
			headers: { "x-studio-token": served.token },
		});
		expect(got.status).toBe(400);
		expect((await laneBody(got)).code).toBe("invalid_query");

		const posted = await fetch(`${served.url}${DATABASE_LANE_BASE}/rows`, {
			method: "POST",
			headers: { "x-studio-token": served.token },
		});
		expect((await laneBody(posted)).code).toBe("invalid_query");
	});

	it("refuses a body past the database lane's limit", async () => {
		// Declared content-length, so the connector answers without reading it.
		const response = await post("/query", {
			runId: "run-abcdef12",
			sql: "s".repeat(600 * 1024),
		});

		expect(response.status).toBe(400);
		expect((await laneBody(response)).message).toContain("database lane");
	});

	it("rejects a body the contract cannot parse", async () => {
		const malformed = await post("/query", "{not json");
		expect(malformed.status).toBe(400);
		expect((await laneBody(malformed)).code).toBe("invalid_query");

		const short = await post("/query", { sql: "select 1", runId: "tiny" });
		expect(short.status).toBe(400);
		expect((await laneBody(short)).code).toBe("invalid_query");
	});

	it("runs a two-statement document and answers the contract's result", async () => {
		const response = await post(
			"/query",
			{ sql: "select 1 as n;\nselect 2 as n", runId: "run-abcdef12" },
			{ headers: { origin: "https://studio.senly.app" } },
		);

		expect(response.status).toBe(200);
		expect(response.headers.get("access-control-allow-origin")).toBe(
			"https://studio.senly.app",
		);
		const body = queryResultSchema.parse(await response.json());
		expect(body.statements).toHaveLength(2);
		// The parsed body reached the lane, so the whole request did.
		expect(body.statements[0]?.sql).toBe("select 1 as n;\nselect 2 as n");
	});

	it("answers the cancel route from the lane's run map", async () => {
		const live = await post("/cancel", { runId: "run-live0001" });
		const gone = await post("/cancel", { runId: "run-dead0001" });

		expect(await live.json()).toEqual({ cancelled: true });
		expect(await gone.json()).toEqual({ cancelled: false });
	});

	it("maps the console error codes onto their statuses", async () => {
		const expected: Array<[DatabaseErrorCode, number]> = [
			["too_many_statements", 400],
			["write_statement", 403],
			["cancelled", 499],
		];

		for (const [code, status] of expected) {
			laneState.failure = code;
			const response = await post("/query", {
				sql: "select 1",
				runId: "run-abcdef12",
			});
			expect(response.status).toBe(status);
			expect((await laneBody(response)).code).toBe(code);
		}
	});
});

describe("studio sql console journal", () => {
	it("records that a run happened, and never its sql", async () => {
		const root = await mkdtemp(join(tmpdir(), "studio-console-journal-"));
		const journal = createRpcJournal({ root });
		const token = generatePairingToken();
		const server = await bootOnFreePort((port) =>
			startStudioConnector({
				port,
				token,
				handshake: buildHandshake({
					connectorVersion: "0.0.0",
					apiVersion: "2026-08-27",
					appName: "database-routes-test",
					nodeEnv: "development",
					readOnly: true,
				}),
				database: stubLane,
				journal,
			}),
		);
		servers.push(server.stop);

		const secret = "select * from customers where email = 'ada@example.com'";
		await fetch(`${server.url}${DATABASE_LANE_BASE}/query`, {
			method: "POST",
			headers: {
				"x-studio-token": token,
				"content-type": "application/json",
			},
			body: JSON.stringify({ sql: secret, runId: "run-abcdef12" }),
		});
		await journal.flush();

		const lines = (await readFile(journalPath(root), "utf8"))
			.split("\n")
			.filter((line) => line !== "");
		const entry = JSON.parse(lines.at(-1) ?? "{}");

		// The op classifies through the existing path-based classifier.
		expect(entry).toMatchObject({
			lane: "database",
			op: "database.query",
			method: "POST",
			path: `${DATABASE_LANE_BASE}/query`,
			outcome: "ok",
			status: 200,
		});
		// The decision this phase took: a reader learns a run happened and how
		// it ended, and cannot reconstruct what it read.
		expect(lines.join("\n")).not.toContain("ada@example.com");
		expect(lines.join("\n")).not.toContain("select");
	});
});
```

Add to that file's imports:

```ts
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
	DATABASE_LANE_BASE,
	encodeRowsQuery,
	queryResultSchema,
	ROWS_LIMIT_MAX,
} from "../src/lanes/database/contract";
import type { QueryRequest, QueryResult } from "../src/lanes/database/contract";
import { createRpcJournal, journalPath } from "../src/server/journal";
```

- [x] **Step 2: Run it and watch it fail**

Run, from `packages/studio`:

```bash
bunx vitest run --config ../../vitest.config.ts tests/database-routes.test.ts
```

Expected: FAIL twice over. At type-check, the `stubLane` literal from Step 1
reports `Object literal may only specify known properties, and 'query' does not
exist in type 'DatabaseLane'` — the lane has no such member yet. At runtime,
`POST /api/studio/database/query` answers **400 `invalid_query`** ("the database
lane is read-only; POST is not allowed"), because `handle` routes only
`/schema`, `/rows` and `/count` to the lane and `serveDatabase` refuses every
non-GET; the journal case fails because `op: "database.query"` is never
recorded at all.

- [x] **Step 3: Give the lane a run map**

In `packages/studio/src/lanes/database/index.ts`. Replace the import block
(`:9-16`) and `DatabaseLane` (`:26-35`):

```ts
import type {
	CancelResult,
	QueryRequest,
	QueryResult,
	RowCount,
	RowsPage,
	RowsQuery,
	SchemaSnapshot,
} from "./contract";
import { StudioDatabaseError } from "./errors";
import { resolveSqlExecutor, STATEMENT_TIMEOUT_MS } from "./executor";
import type { SqlExecutor } from "./executor";
import { introspectPostgres } from "./introspect";
import { countRows, readRows } from "./read";
import type { CountQuery } from "./read";
import { runQuery } from "./run";

export type { CountQuery } from "./read";

export type DatabaseLane = {
	/** The cached snapshot, captured on first use. */
	schema(): Promise<SchemaSnapshot>;
	rows(query: RowsQuery): Promise<RowsPage>;
	count(query: CountQuery): Promise<RowCount>;
	/**
	 * Run a console document. The request's `runId` is the only handle
	 * {@link DatabaseLane.cancel} has, and it is live only while the run is.
	 */
	query(request: QueryRequest): Promise<QueryResult>;
	cancel(runId: string): Promise<CancelResult>;
	/** Re-introspect after a migration and replace the cached snapshot. */
	refresh(): Promise<SchemaSnapshot>;
	/** Release anything the lane opened. Call at connector shutdown. */
	close(): Promise<void>;
};
```

Then, inside `createDatabaseLane`, beside the `executor`/`captured` state
(`:48-55`):

```ts
/**
 * One controller per in-flight console run. This map is the only thing that
 * makes `/cancel` addressable, and a run removes itself in a `finally` — so
 * a click that lands after the run finished reports `cancelled: false`
 * instead of aborting the next run that reuses the id.
 */
const running = new Map<string, AbortController>();
```

and in the returned object (`:78-89`), beside `rows`/`count`:

```ts
		query: async (request) => {
			if (running.has(request.runId)) {
				throw new StudioDatabaseError(
					"invalid_query",
					`a console run with id ${request.runId} is already in flight.`,
				);
			}
			const controller = new AbortController();
			running.set(request.runId, controller);
			try {
				// The console sets its own `statement_timeout` inside the run, so
				// the executor's per-statement budget applies only to the
				// explorer's reads and to the out-of-band cancel.
				return await runQuery({
					executor: connect(),
					request,
					signal: controller.signal,
				});
			} finally {
				running.delete(request.runId);
			}
		},
		cancel: async (runId) => {
			const controller = running.get(runId);
			controller?.abort();
			return { cancelled: controller !== undefined };
		},
```

and in `close` (`:83-88`), before releasing the executor:

```ts
		close: async () => {
			// A connector shutting down must not leave a statement running on a
			// connection it is about to release.
			for (const controller of running.values()) controller.abort();
			running.clear();
			const open = executor;
			executor = null;
			captured = null;
			await open?.close?.();
		},
```

- [x] **Step 4: Serve the two routes**

In `packages/studio/src/server/connector.ts`.

First, route them. Replace the database branch in `handle` (`:292-300`):

```ts
if (
	url.pathname === `${DATABASE_LANE_BASE}/schema` ||
	url.pathname === `${DATABASE_LANE_BASE}/rows` ||
	url.pathname === `${DATABASE_LANE_BASE}/count` ||
	url.pathname === `${DATABASE_LANE_BASE}/query` ||
	url.pathname === `${DATABASE_LANE_BASE}/cancel`
) {
	// The lane reads asynchronously; `serveDatabase` owns the response and
	// answers every failure itself, so nothing can escape this handler.
	void serveDatabase(request, response, url, ctx, corsOrigin);
	return;
}
```

Second, make `readBody` serve both lanes. Replace `:369` and `:380-394`, and the
two limit checks at `:392` and `:408`:

```ts
const DOMAIN_BODY_LIMIT_BYTES = 64 * 1024;

/**
 * How much request body the database lane accepts.
 *
 * `QUERY_SQL_MAX_CHARS` is 100_000 *characters*, and UTF-8 spends up to four
 * bytes on one, so a byte cap under 400 KB would refuse a document the wire
 * contract calls valid. 512 KiB covers that worst case plus json framing. Like
 * the domain lane's cap this is not a security boundary — the connector is
 * loopback and token-guarded — it is what stops a stuck client from making the
 * connector buffer without end.
 */
const DATABASE_BODY_LIMIT_BYTES = 512 * 1024;

/**
 * Read a request body, refusing anything past `limit`.
 *
 * `content-length` is checked first so the ordinary oversize case costs zero
 * bytes read; the streaming count is still enforced, because a chunked upload
 * declares no length. On refusal the stream is paused rather than destroyed —
 * the caller answers first and destroys the socket once the response has
 * flushed, or the client reads a connection reset instead of the reason.
 */
const readBody = (
	request: IncomingMessage,
	limit: number,
	lane: string,
): Promise<BodyRead> => {
	const tooLarge = `the request body is larger than the ${limit} bytes the ${lane} lane accepts.`;
	const declared = Number(headerGet(request.headers, "content-length") ?? "");
	if (Number.isFinite(declared) && declared > limit) {
		return Promise.resolve({ ok: false, message: tooLarge });
	}
	// … unchanged, with both `DOMAIN_BODY_LIMIT_BYTES` comparisons replaced by
	// `limit`.
```

and its call in `serveDomain` (`:492`):

```ts
const body = await readBody(request, DOMAIN_BODY_LIMIT_BYTES, "domain");
```

Third, the console dispatch. Add above `readDatabase` (`:563`):

```ts
/** One issue is what a caller can act on; the rest repeat the same mistake. */
const invalidQuery = (
	error: z.ZodError,
	subject: string,
): StudioDatabaseError => {
	const issue = error.issues[0];
	return new StudioDatabaseError(
		"invalid_query",
		issue === undefined
			? `the ${subject} could not be parsed.`
			: `${issue.path.join(".") || subject}: ${issue.message}`,
	);
};

/**
 * Answer a console request. The lane owns the run, its cancellation and its
 * error codes; this owns only the two things the connector can: decoding the
 * body, and tying the socket closing to a cancel.
 */
const runConsole = async (
	lane: DatabaseLane,
	request: IncomingMessage,
	url: URL,
	text: string,
): Promise<QueryResult | CancelResult> => {
	let payload: unknown;
	try {
		payload = JSON.parse(text);
	} catch {
		throw new StudioDatabaseError(
			"invalid_query",
			"the request body is not valid json.",
		);
	}

	if (url.pathname === `${DATABASE_LANE_BASE}/cancel`) {
		const parsed = cancelRequestSchema.safeParse(payload);
		if (!parsed.success) throw invalidQuery(parsed.error, "body");
		return lane.cancel(parsed.data.runId);
	}

	const parsed = queryRequestSchema.safeParse(payload);
	if (!parsed.success) throw invalidQuery(parsed.error, "body");
	const runId = parsed.data.runId;
	// A closed tab must not leave a statement running: the socket closing is
	// the same signal the cancel button sends. After a normal response the run
	// is already out of the lane's map, so this is a no-op.
	request.on("close", () => {
		void lane.cancel(runId);
	});
	return lane.query(parsed.data);
};
```

Rewrite `readDatabase`'s own parse failure (`:569-578`) to use the shared
helper, so both paths report a zod issue the same way:

```ts
const parsed = decodeRowsQuery(url.searchParams);
if (!parsed.success) throw invalidQuery(parsed.error, "query");
```

Then replace the method gate and the dispatch inside `serveDatabase`
(`:625-658`, everything after the guard):

```ts
const lane = ctx.database;
if (lane === null) {
	const error = new StudioDatabaseError(
		"no_sql_access",
		"this connector was started without a readable database, so the explorer has nothing to read.",
	);
	respond(
		response,
		DATABASE_ERROR_STATUS[error.code],
		JSON.stringify({ code: error.code, message: error.message }),
		headers,
	);
	return;
}

// The console is the lane's only POST surface: everything else is a read,
// and the read paths stay GET-only exactly as before.
const console =
	url.pathname === `${DATABASE_LANE_BASE}/query` ||
	url.pathname === `${DATABASE_LANE_BASE}/cancel`;
const method = request.method ?? "GET";
const allowed = console ? "POST" : "GET";
if (method !== allowed) {
	const error = new StudioDatabaseError(
		"invalid_query",
		`${method} is not allowed on ${url.pathname}; this path answers ${allowed}.`,
	);
	respond(
		response,
		DATABASE_ERROR_STATUS[error.code],
		JSON.stringify({ code: error.code, message: error.message }),
		headers,
	);
	return;
}

try {
	if (!console) {
		respond(
			response,
			200,
			JSON.stringify(await readDatabase(lane, url)),
			headers,
		);
		return;
	}

	const body = await readBody(request, DATABASE_BODY_LIMIT_BYTES, "database");
	if (!body.ok) {
		// `connection: close` plus a destroy after the flush: the refusal has
		// to reach the client, and the rest of the upload must not.
		respond(
			response,
			DATABASE_ERROR_STATUS.invalid_query,
			JSON.stringify({ code: "invalid_query", message: body.message }),
			{ ...headers, connection: "close" },
		);
		response.on("finish", () => request.destroy());
		return;
	}
	respond(
		response,
		200,
		JSON.stringify(await runConsole(lane, request, url, body.text)),
		headers,
	);
} catch (error) {
	const mapped =
		error instanceof StudioDatabaseError
			? error
			: new StudioDatabaseError(
					"query_failed",
					"the database lane could not answer this request.",
				);
	// `statement` rides along only when the failure belongs to one, so the
	// editor can underline it. Built by branch rather than a conditional
	// spread, which `anti-slop/no-conditional-empty-object-spread` flags.
	const body: DatabaseErrorBody =
		mapped.statement === null
			? { code: mapped.code, message: mapped.message }
			: {
					code: mapped.code,
					message: mapped.message,
					statement: mapped.statement,
				};
	respond(
		response,
		DATABASE_ERROR_STATUS[mapped.code],
		JSON.stringify(body),
		headers,
	);
}
```

Finally the imports (`:8-13` and the type block below it):

```ts
import type { DatabaseLane } from "../lanes/database";
import {
	cancelRequestSchema,
	DATABASE_LANE_BASE,
	decodeRowsQuery,
	queryRequestSchema,
} from "../lanes/database/contract";
import type {
	CancelResult,
	DatabaseErrorBody,
	QueryResult,
	RowCount,
	RowsPage,
	SchemaSnapshot,
} from "../lanes/database/contract";
```

plus, at the top of the import block, the type-only zod import `invalidQuery`
needs:

```ts
import type * as z from "zod";
```

- [x] **Step 5: Run the route tests**

Run, from `packages/studio`:

```bash
bunx vitest run --config ../../vitest.config.ts tests/database-routes.test.ts
```

Expected: 15 passed. None of this file needs Docker — the lane is stubbed, which
is the file's stated division of labour (`database-routes.test.ts:5-7`): the
wire is proven here, the SQL behaviour against real postgres in
`database-lane.test.ts`.

- [x] **Step 6: Commit**

```bash
git add packages/studio/src/lanes/database/index.ts packages/studio/src/server/connector.ts packages/studio/tests/database-routes.test.ts
git commit -m "feat(studio): serve the sql console query and cancel routes"
```

---

#### Which of this slice's tests need Docker

- **No Docker** — `tests/database-run.test.ts` (20 cases: splitting,
  classification, the request contract, the runner over a fake executor, the
  explain parser) and `tests/database-routes.test.ts` (15 cases: token guard,
  origin guard, method guard, oversize body, unparseable body, the two-statement
  run, cancel, the three new status mappings, the journal).
- **Docker** — the seven cases appended to `tests/database-lane.test.ts`. Every
  one of them asserts a server behaviour the design rests on: `begin read only`
  refusing a write with `25006`, `set local statement_timeout` reverting with
  the transaction, `statement_timeout` firing as `57014`, `pg_cancel_backend`
  ending a statement and leaving the connection usable, a real
  `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` payload, and the text-format
  fallback. None has a weaker version worth writing, and a skipped describe is
  not a pass.

## Slice decisions: the editor half (Tasks 5-6)

Four choices are made here rather than left to the implementer, because each
one is a dependency or a URL shape that is expensive to reverse once code
exists. Every size below is a measured `bun build --minify --target=browser`
of a real entry module against the pinned versions, not an estimate.

**1. Hand-wired CodeMirror, individual packages, no `codemirror` meta-package
and no `@uiw/react-codemirror`.**

The dependency set, with a reason each — this repo quarantines dependencies,
so a package with no reason is a package that does not land:

| package                    | version    | why it is here                                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@codemirror/state`        | `^6.7.4`   | `EditorState`, `Compartment`, `Prec`. The document model; nothing works without it.                                                                                                                                                                                                                                                                                             |
| `@codemirror/view`         | `^6.43.11` | `EditorView`, `keymap`, `lineNumbers`, `placeholder`, `drawSelection`. The only DOM-touching package.                                                                                                                                                                                                                                                                           |
| `@codemirror/language`     | `^6.12.4`  | `HighlightStyle`, `syntaxHighlighting`, `ensureSyntaxTree`, `bracketMatching`, `indentOnInput`. `ensureSyntaxTree` is what makes statement-under-cursor resolution provable in a node test.                                                                                                                                                                                     |
| `@codemirror/commands`     | `^6.11.0`  | `defaultKeymap`, `history`, `historyKeymap`. Undo and the standard editing keys; hand-rolling those is how an editor gets a reputation.                                                                                                                                                                                                                                         |
| `@codemirror/autocomplete` | `^6.20.3`  | `autocompletion`, `completionKeymap`, `closeBrackets`, and the `Completion`/`CompletionContext` types the schema source is typed against.                                                                                                                                                                                                                                       |
| `@codemirror/lang-sql`     | `^6.10.0`  | The real Lezer SQL grammar, the `PostgreSQL` dialect, and `schemaCompletionSource` — which already resolves `FROM customers c` → `c.` → customers' columns off the parse tree (`dist/index.js`, `getAliases` at the `sourceContext` call site). That is the entire problem data-peek solves with a regex in `sql-editor.ts:203-235`, and it is why none of that file is lifted. |
| `@lezer/highlight`         | `^1.2.3`   | The `tags` vocabulary. `SQL_TAG_STYLES` names `tags.keyword`, `tags.typeName`, `tags.standard(tags.name)` and so on; those are values, not types, so the package is a direct dependency rather than a transitive one.                                                                                                                                                           |
| `sql-formatter`            | `^15.8.2`  | `Mod+Shift+F`. See decision 3.                                                                                                                                                                                                                                                                                                                                                  |

Measured, minified, gzipped, for the seven editor packages wired the way
`editor.tsx` wires them: **395 KB raw / 128 KB gzip**. That is the whole
justification for decision 5 in the batch brief — the shell boots in under
two seconds and Monaco's ~3 MB plus worker plumbing does not fit in that
budget, while this does, _and only when the console is opened_ (below).

- **Not the `codemirror` meta-package.** Its only export is `basicSetup`,
  which pulls `@codemirror/search`, `@codemirror/lint`, code folding and a
  fold gutter this console never shows. The list of extensions in
  `editor.tsx` is fifteen lines and says exactly what the editor does.
- **Not `@uiw/react-codemirror`.** It is a second value-synchronisation
  policy stacked on the one this component needs anyway (an `EditorView` is
  not a React-rendered subtree, so _something_ has to diff `value` against
  `view.state.doc` and dispatch only on a real difference). Two policies
  means two places for a cursor to jump. It also depends on the meta-package,
  so it re-adds everything the previous bullet removed. On React 19
  strict-mode double mounting the hand-wired version is the _simpler_ case,
  not the harder one: one `useEffect` with `[]` deps owns the view's entire
  life and returns `view.destroy()`, so the mount-unmount-remount sequence
  destroys a view and builds a fresh one — exactly what a real unmount does.
  The three push effects (`value`, `schema`, `disabled`) all no-op when
  `view.current` is `null`, which is the state between the two mounts.
- **Loaded lazily.** `editor.tsx` is reached through
  `lazy(() => import("./editor").then((module) => ({ default: module.SqlEditor })))`
  in Task 6. Every other route in this app is eagerly loaded on purpose
  (`router.tsx:93-94`) and that stays true — the console _route_ is eager,
  its editor _component_ is not. 128 KB gzip on the boot path of a shell
  whose boot budget is the reason CodeMirror was chosen would be
  self-defeating.

**2. The theme is never fed into CodeMirror, because CodeMirror never learns
a colour.**

Every entry in `SQL_TAG_STYLES` uses `TagStyle`'s `class` field instead of a
style object, so `syntaxHighlighting` emits class names and no colour rules.
The classes are styled in `editor.css` from `--senly-code-*` variables, and
those variables move to a new `components/code-palette.css` that both
`json-code.css` and `editor.css` import. Switching `data-senly-theme` on
`<html>` therefore restyles the editor through the cascade: no React render,
no `Compartment.reconfigure`, no `useTheme` subscription in the editor at
all. The chrome CodeMirror insists on owning (selection, gutter, caret,
completion popup) goes through `EditorView.theme`, whose values are
`var(--senly-color-*)` strings — resolved at paint time, so they follow the
attribute too. There is no hex literal anywhere in this slice outside
`code-palette.css`.

**3. `sql-formatter` lands, but only its Postgres dialect.**

`import { format } from "sql-formatter"` drags all twelve dialect grammars:
295 KB raw / **75.6 KB gzip**. `import { formatDialect, postgresql }` is
73.7 KB raw / **20 KB gzip** — measured, same build. 20 KB inside a chunk
that is already 128 KB and already lazy is worth a working `Mod+Shift+F`;
75 KB for eleven dialects this connector refuses (`unsupported_dialect`, 501) is not. So the dependency is added and the barrel import is banned by
the code that uses it. A dead keybinding was the alternative and it is worse
than both.

**4. Statement-under-cursor is offered, and it does not change `onRun`'s
contract.**

`Mod+Enter` behaves exactly as the batch contract specifies: the selection
when there is one, the whole document when there is not. `Mod+Shift+Enter`
is an _additional_ binding that passes the statement under the cursor
through the same `onRun(sql: string)` callback. The signature is unchanged;
what the page does with the string is unchanged. Resolution is not a regex —
it reads the Lezer parse tree's `Statement` children, so `select 'a;b'` and
`select $$one;two$$` are single statements, which is the case data-peek
needs 560 lines of `sql-parser.ts` to get right and which a regex in the
browser would get wrong. This is verified: see the four `statementAt` cases
in Task 5 Step 2, all of which were run against
`@codemirror/lang-sql@6.10.0` before this plan was written.

> Main owns the amendment to
> `docs/superpowers/plans/2026-09-11-studio-code-colour.md` — its "no
> syntax-highlighting dependency" rule is what decision 1 overrides, and the
> reason (a real grammar plus schema-aware completion, at an eighth of
> Monaco's weight, in a lazy chunk) belongs in that file's own words.

---

### Task 5: The CodeMirror SQL editor

**Files:**

- Create: `packages/studio/ui/src/routes/database/console/editor-language.ts`
- Create: `packages/studio/ui/src/routes/database/console/editor.tsx`
- Create: `packages/studio/ui/src/routes/database/console/editor.css`
- Create: `packages/studio/ui/src/components/code-palette.css`
- Modify: `packages/studio/ui/src/components/json-code.css:1-36` (the palette block moves out; the `.senly-json__*` rules stay, and the two literal classes collapse onto one variable)
- Modify: `packages/studio/package.json:30-44` (eight dependencies)
- Test: `packages/studio/ui/tests/console-editor-language.test.ts`

Not touched by this task: `packages/studio/ui/src/components/json-code.tsx`
and `json-tokens.ts` (the scanner and its kinds are unchanged — only where
the colour variables are _declared_ moves), `router.tsx`, anything under
`packages/studio/src`, and every file in the `console/` directory other than
the three named above. Tasks 7-9 own `console/results.tsx`,
`console/explain-tree.tsx`, `console/explain-view.ts`, `console/export.ts`
and `console/export-menu.tsx`; Tasks 10-12 own `console/history.ts`,
`console/saved.ts` and `console/pickers.tsx`. If a diff in this task reaches
any of those, it is wrong.

**Interfaces:**

- Consumes: `SchemaSnapshot`, `TableMeta`, `ColumnMeta` from
  `packages/studio/src/lanes/database/contract.ts:69-78` — already on the
  wire, already fetched by `useSchemaSnapshot` (`lib/queries.ts:113`). No
  new server work is needed for completion.
- Produces, from `console/editor-language.ts`:

```ts
export type StatementSpan = { sql: string; from: number; to: number };
export type ColumnsBySource = Record<string, Completion[]>;

export const sqlLanguage: LRLanguage;
export const SQL_TAG_STYLES: readonly TagStyle[];
export const defaultSchemaOf: (snapshot: SchemaSnapshot) => string;
export const sqlNamespace: (snapshot: SchemaSnapshot) => SQLNamespace;
export const columnsBySource: (snapshot: SchemaSnapshot) => ColumnsBySource;
export const statementAt: (
	state: EditorState,
	pos: number,
) => StatementSpan | null;
export const runTarget: (state: EditorState) => string;
export const inScopeColumnSource: (
	columns: ColumnsBySource,
	defaultSchema: string,
) => CompletionSource;
```

- Produces, from `console/editor.tsx`:

```tsx
export type SqlEditorProps = {
	value: string;
	schema: SchemaSnapshot | null;
	disabled: boolean;
	onChange: (sql: string) => void;
	onRun: (sql: string) => void;
};
export const SqlEditor: (props: SqlEditorProps) => ReactElement;
```

`schema` is nullable where the batch contract writes `SchemaSnapshot`: the
snapshot is a network read (`useSchemaSnapshot`) and the editor has to be
typeable while it is pending. A caller holding a `SchemaSnapshot` still
typechecks; completion simply falls back to keywords-only until it arrives.

- Produces, in CSS: the variables `--senly-code-key`, `--senly-code-string`,
  `--senly-code-number`, `--senly-code-literal`, `--senly-code-keyword`,
  `--senly-code-type`, `--senly-code-function`, `--senly-code-comment`,
  `--senly-code-punctuation`, `--senly-code-selection`, declared once in
  `components/code-palette.css` for both themes.

**What is completed, and what is not.** Completed: schema names; table names
(bare for the default schema, `schema.table` elsewhere); a table's columns
behind a qualifier, including an alias — `select c.` with
`from customers c` in the same statement offers customers' columns, which
`schemaCompletionSource` resolves from the parse tree by itself; unqualified
columns of every table the current statement's `FROM`/`JOIN`/`UPDATE`/`INTO`
clauses name, contributed by `inScopeColumnSource`; upper-case keywords from
the Postgres dialect. Not completed: functions, casts and type names
(`SQL_FUNCTIONS`/`SQL_TYPES` in data-peek's editor are two hand-maintained
literal lists and this connector can introspect neither today); columns of a
CTE or a subquery alias (the alias maps to no table in the snapshot);
snippets; cross-database references. Two tables in scope that share a column
name contribute one entry, whose `detail` names the table it came from —
unqualified `id` is ambiguous in SQL too.

**Global hotkeys.** `Mod+K` keeps working inside the editor because nothing
in this extension set binds it: `@codemirror/commands` binds `Mod-a`,
`Mod-i`, `Mod-u`, `Mod-y`, `Mod-z`, `Mod-Enter` and the arrow/Home/End
family, and `Ctrl-k` on macOS is `Ctrl`, not `Cmd`. The event reaches the
document listener `useHotkey` registers and the palette opens. `/` stands
down by itself: `layout.tsx:71-95`'s `useEditableFocus` watches
`document.activeElement.isContentEditable`, and CodeMirror's `.cm-content`
is `contenteditable="true"`, so the registration is `enabled: false` while
the editor has focus and its provider-wide `preventDefault` never fires. The
console route is a child of `DatabaseLayout`, so that hook is mounted above
it. In the other direction, this editor's three bindings carry
`stopPropagation: true`, so `Mod+Enter` inside the editor never also reaches
a page-level registration — which is what lets Task 6 register `Mod+Enter`
globally without double-running a query.

---

- [x] **Step 1: Add the editor dependencies**

Run, from the repo root:

```sh
bun add --cwd packages/studio @codemirror/state@^6.7.4 @codemirror/view@^6.43.11 @codemirror/language@^6.12.4 @codemirror/commands@^6.11.0 @codemirror/autocomplete@^6.20.3 @codemirror/lang-sql@^6.10.0 @lezer/highlight@^1.2.3 sql-formatter@^15.8.2
```

`packages/studio/package.json`'s `dependencies` block must end up in the
repo's alphabetical order — the `@codemirror/*` entries and `@lezer/highlight`
sort above `@senly/core`, and `sql-formatter` between `react-dom` and `zod`:

```json
	"dependencies": {
		"@codemirror/autocomplete": "^6.20.3",
		"@codemirror/commands": "^6.11.0",
		"@codemirror/lang-sql": "^6.10.0",
		"@codemirror/language": "^6.12.4",
		"@codemirror/state": "^6.7.4",
		"@codemirror/view": "^6.43.11",
		"@lezer/highlight": "^1.2.3",
		"@senly/core": "workspace:*",
		"@senly/ui": "workspace:*",
		"@tanstack/react-hotkeys": "^0.10.0",
		"@tanstack/react-query": "^5.102.8",
		"@tanstack/react-router": "^1.170.34",
		"@tanstack/react-table": "^9.2.4",
		"@tanstack/react-virtual": "^3.14.11",
		"lucide-react": "^1.44.0",
		"motion": "^13.2.0",
		"nuqs": "^2.10.1",
		"react": "^19.2.8",
		"react-dom": "^19.2.8",
		"sql-formatter": "^15.8.2",
		"zod": "^4.4.3"
	},
```

There is no `packages/studio/ui/package.json` — the UI is built from this
one. Do not create it.

- [x] **Step 2: Write the failing test**

Create `packages/studio/ui/tests/console-editor-language.test.ts`. Every
case here runs without a DOM, which is the whole reason this logic is not in
`editor.tsx`: `EditorState`, the Lezer parser and `CompletionContext` are
plain objects, and only `EditorView` needs a browser.

```ts
/**
 * The editor's headless half: what the completion popup can offer, which
 * statement `Mod+Shift+Enter` runs, and the promise that no SQL token
 * carries a colour of its own.
 *
 * There is no DOM test harness in this repo, so nothing here builds an
 * `EditorView`. An `EditorState` with the Postgres grammar is enough to
 * parse, and `CompletionContext` is enough to ask a completion source what
 * it would say — which is the behaviour a reader actually observes.
 */
import { readFileSync } from "node:fs";

import { CompletionContext } from "@codemirror/autocomplete";
import { PostgreSQL, schemaCompletionSource } from "@codemirror/lang-sql";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";

import type {
	SchemaSnapshot,
	TableMeta,
} from "../../src/lanes/database/contract";
import {
	columnsBySource,
	defaultSchemaOf,
	inScopeColumnSource,
	runTarget,
	SQL_TAG_STYLES,
	sqlLanguage,
	sqlNamespace,
	statementAt,
} from "../src/routes/database/console/editor-language";

const column = (name: string, dataType: string) => ({
	name,
	dataType,
	nullable: false,
	isPrimaryKey: name === "id",
	isUnique: false,
	hasDefault: false,
	defaultExpression: null,
	isGenerated: false,
	enumValues: null,
	maxLength: null,
	ordinal: 0,
});

const table = (
	schema: string,
	name: string,
	columns: { name: string; dataType: string }[],
): TableMeta => ({
	schema,
	name,
	columns: columns.map((each) => column(each.name, each.dataType)),
	primaryKey: ["id"],
	foreignKeys: [],
	indexes: [],
	approximateRowCount: null,
	senlyOwned: false,
});

const SNAPSHOT: SchemaSnapshot = {
	dialect: "postgres",
	capturedAt: "2026-09-12T00:00:00.000Z",
	readOnly: false,
	tables: [
		table("public", "customers", [
			{ name: "id", dataType: "uuid" },
			{ name: "email", dataType: "text" },
		]),
		table("public", "orders", [
			{ name: "id", dataType: "uuid" },
			{ name: "total", dataType: "numeric" },
		]),
		table("audit", "logs", [{ name: "at", dataType: "timestamptz" }]),
	],
};

const stateFor = (doc: string): EditorState =>
	EditorState.create({ doc, extensions: [sqlLanguage] });

/** What a source would put in the popup at `pos`, labels only. */
const offered = (
	source: ReturnType<typeof inScopeColumnSource>,
	doc: string,
	pos: number,
): string[] => {
	const result = source(new CompletionContext(stateFor(doc), pos, true));
	if (result === null || result instanceof Promise) return [];
	return result.options.map((option) => option.label);
};

describe("statementAt", () => {
	it("picks the statement the cursor is inside", () => {
		const doc = "select 1;\nselect 2;\nselect 3;";
		expect(statementAt(stateFor(doc), doc.indexOf("select 2") + 3)).toEqual({
			sql: "select 2;",
			from: 10,
			to: 19,
		});
	});

	it("is not fooled by a semicolon inside a string or a dollar-quoted body", () => {
		// The case a regex splitter gets wrong, and the reason this reads the
		// grammar's own parse tree instead of scanning characters.
		expect(statementAt(stateFor("select 'a;b' as x;\nselect 2;"), 5)?.sql).toBe(
			"select 'a;b' as x;",
		);
		expect(
			statementAt(stateFor("select $$one;two$$;\nselect 2;"), 5)?.sql,
		).toBe("select $$one;two$$;");
	});

	it("falls back to the preceding statement when the cursor sits in a comment", () => {
		const doc = "select 1;\n-- a note\nselect 2;";
		expect(statementAt(stateFor(doc), doc.indexOf("note"))?.sql).toBe(
			"select 1;",
		);
	});

	it("has nothing to offer for a document with no statement", () => {
		expect(statementAt(stateFor("   "), 1)).toBeNull();
	});
});

describe("runTarget", () => {
	it("runs the selection when there is one and the whole document when there is not", () => {
		const doc = "select 1;\nselect 2;";
		const whole = EditorState.create({ doc, extensions: [sqlLanguage] });
		expect(runTarget(whole)).toBe("select 1;\nselect 2;");

		const selected = EditorState.create({
			doc,
			selection: { anchor: 10, head: 19 },
			extensions: [sqlLanguage],
		});
		expect(runTarget(selected)).toBe("select 2;");
	});
});

describe("sql completion", () => {
	const schemaSource = schemaCompletionSource({
		dialect: PostgreSQL,
		schema: sqlNamespace(SNAPSHOT),
		defaultSchema: defaultSchemaOf(SNAPSHOT),
	});
	const scopeSource = inScopeColumnSource(
		columnsBySource(SNAPSHOT),
		defaultSchemaOf(SNAPSHOT),
	);

	it("offers the snapshot's schemas and the default schema's tables after FROM", () => {
		const doc = "select * from ";
		expect(offered(schemaSource, doc, doc.length)).toEqual([
			"public",
			"audit",
			"customers",
			"orders",
		]);
	});

	it("offers a table's columns behind its alias", () => {
		const doc = "select c. from customers c";
		expect(offered(schemaSource, doc, doc.indexOf(".") + 1)).toEqual([
			"id",
			"email",
		]);
		const qualified = "select o. from public.orders as o";
		expect(
			offered(schemaSource, qualified, qualified.indexOf(".") + 1),
		).toEqual(["id", "total"]);
	});

	it("offers the statement's in-scope columns where a bare name is legal", () => {
		const where = "select * from customers where ";
		expect(offered(scopeSource, where, where.length)).toEqual(["id", "email"]);

		// Both sides of a join, deduplicated by label.
		const joined =
			"select  from public.orders as o join customers c on c.id = o.id";
		expect(offered(scopeSource, joined, 7)).toEqual(["id", "total", "email"]);
	});

	it("keeps the in-scope source out of the positions the schema source owns", () => {
		const afterDot = "select c. from customers c";
		expect(offered(scopeSource, afterDot, afterDot.indexOf(".") + 1)).toEqual(
			[],
		);
		const afterFrom = "select * from ";
		expect(offered(scopeSource, afterFrom, afterFrom.length)).toEqual([]);
	});
});

describe("SQL_TAG_STYLES", () => {
	it("paints every token through the shared code palette, never a colour of its own", () => {
		// The only guard available without a DOM, and the one that matters:
		// a literal hex here would be a second colour vocabulary that the
		// theme attribute cannot reach.
		const editorCss = readFileSync(
			new URL("../src/routes/database/console/editor.css", import.meta.url),
			"utf8",
		);
		const paletteCss = readFileSync(
			new URL("../src/components/code-palette.css", import.meta.url),
			"utf8",
		);
		const declared = paletteCss.match(/--senly-code-[a-z-]+(?=:)/g) ?? [];

		for (const style of SQL_TAG_STYLES) {
			expect(Object.keys(style).sort()).toEqual(["class", "tag"]);
			const rule = new RegExp(
				`\\.${String(style.class)}\\s*\\{([^}]*)\\}`,
			).exec(editorCss);
			expect(rule, `${String(style.class)} is unstyled`).not.toBeNull();
			const used = (rule?.[1] ?? "").match(/--senly-code-[a-z-]+/g) ?? [];
			expect(used.length).toBeGreaterThan(0);
			for (const name of used) expect(declared).toContain(name);
		}
	});
});
```

- [x] **Step 3: Run it and watch it fail**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests/console-editor-language.test.ts`

Expected: FAIL — `Failed to resolve import "../src/routes/database/console/editor-language"`. The
module does not exist yet; neither do `editor.css` or `code-palette.css`,
which the last case reads off disk.

- [x] **Step 4: Write the headless half**

Create `packages/studio/ui/src/routes/database/console/editor-language.ts`.

```ts
/**
 * Everything the SQL editor does that does not need a DOM.
 *
 * It is a separate module because this repo has no DOM test harness: an
 * `EditorView` cannot be built under vitest, but an `EditorState`, the Lezer
 * parse tree and a `CompletionContext` all can — so the completion sources,
 * the statement lookup and the token-to-class map are provable in a plain
 * node test, and `editor.tsx` is left holding only the wiring.
 *
 * Note what is absent: alias extraction. `schemaCompletionSource` already
 * walks the parse tree for `FROM x AS y`, so data-peek's regex
 * (`apps/desktop/src/renderer/src/components/sql-editor.tsx:203-235`) has
 * no counterpart here — the grammar does that job, and does it through
 * quoting and comments that a regex cannot see.
 */
import type { Completion, CompletionSource } from "@codemirror/autocomplete";
import { PostgreSQL } from "@codemirror/lang-sql";
import type { SQLNamespace } from "@codemirror/lang-sql";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { TagStyle } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { tags } from "@lezer/highlight";

import type { SchemaSnapshot } from "../../../../../src/lanes/database/contract";

/** The grammar alone, so a test can parse without an `EditorView`. */
export const sqlLanguage = PostgreSQL.language;

/**
 * Class names, never colours: `syntaxHighlighting` emits these verbatim and
 * `editor.css` gives them the same `--senly-code-*` variables the JSON
 * viewer uses. That is what makes a theme switch a pure cascade event.
 *
 * The tags are the ones `@codemirror/lang-sql` actually assigns (its
 * `styleTags` block): `Builtin` is `standard(name)`, `QuotedIdentifier` is
 * `special(string)`, `SpecialVar` — `$1` and friends — is `special(name)`.
 * Plain `tags.name` is deliberately absent: an identifier is the text, and
 * colouring it too would leave nothing unpainted to read against.
 */
export const SQL_TAG_STYLES: readonly TagStyle[] = [
	{ tag: tags.keyword, class: "senly-code__keyword" },
	{ tag: tags.typeName, class: "senly-code__type" },
	{ tag: tags.standard(tags.name), class: "senly-code__function" },
	{
		tag: [tags.string, tags.special(tags.string)],
		class: "senly-code__string",
	},
	{ tag: tags.number, class: "senly-code__number" },
	{ tag: [tags.bool, tags.null], class: "senly-code__literal" },
	{
		tag: [tags.lineComment, tags.blockComment],
		class: "senly-code__comment",
	},
	{ tag: tags.special(tags.name), class: "senly-code__key" },
	{
		tag: [
			tags.operator,
			tags.punctuation,
			tags.paren,
			tags.brace,
			tags.squareBracket,
		],
		class: "senly-code__punctuation",
	},
];

/**
 * Which schema an unqualified table name means. `public` when the snapshot
 * has it, because that is what an unqualified name resolves to in a default
 * `search_path`; otherwise the first schema the snapshot carries, so a
 * single-schema app still completes bare names.
 */
export const defaultSchemaOf = (snapshot: SchemaSnapshot): string => {
	let first: string | null = null;
	for (const table of snapshot.tables) {
		if (table.schema === "public") return "public";
		if (first === null) first = table.schema;
	}
	return first ?? "public";
};

/**
 * The snapshot as `schemaCompletionSource` wants it: schema → table →
 * columns. `detail` is the column's physical type, so the popup answers
 * "what is this column" without a second lookup.
 */
export const sqlNamespace = (snapshot: SchemaSnapshot): SQLNamespace => {
	const namespace: Record<string, Record<string, Completion[]>> = {};
	for (const table of snapshot.tables) {
		const tables = namespace[table.schema] ?? {};
		namespace[table.schema] = tables;
		tables[table.name] = table.columns.map((column) => ({
			label: column.name,
			type: "property",
			detail: column.dataType,
		}));
	}
	return namespace;
};

export type ColumnsBySource = Record<string, Completion[]>;

/** The same columns, keyed `schema.table`, for the in-scope source below. */
export const columnsBySource = (snapshot: SchemaSnapshot): ColumnsBySource => {
	const columns: ColumnsBySource = {};
	for (const table of snapshot.tables) {
		columns[`${table.schema}.${table.name}`] = table.columns.map((column) => ({
			label: column.name,
			type: "property",
			detail: `${table.name}.${column.name}`,
		}));
	}
	return columns;
};

export type StatementSpan = { sql: string; from: number; to: number };

/** A complete parse, or the best incremental one for a very large draft. */
const treeFor = (state: EditorState) =>
	ensureSyntaxTree(state, state.doc.length, 2_000) ?? syntaxTree(state);

const statementNodeAt = (
	state: EditorState,
	pos: number,
): SyntaxNode | null => {
	let first: SyntaxNode | null = null;
	let preceding: SyntaxNode | null = null;
	for (const node of treeFor(state).topNode.getChildren("Statement")) {
		if (first === null) first = node;
		if (node.from <= pos && pos <= node.to) return node;
		if (node.to <= pos) preceding = node;
	}
	return preceding ?? first;
};

/**
 * The statement the cursor is in. A cursor in the whitespace or comment
 * between two statements belongs to the one before it — that is where the
 * reader just finished typing. A cursor before the first statement gets the
 * first, because there is nothing behind it to mean.
 */
export const statementAt = (
	state: EditorState,
	pos: number,
): StatementSpan | null => {
	const node = statementNodeAt(state, pos);
	if (node === null) return null;
	const sql = state.doc.sliceString(node.from, node.to).trim();
	return sql === "" ? null : { sql, from: node.from, to: node.to };
};

/** What `Mod+Enter` runs: the selection when there is one, else everything. */
export const runTarget = (state: EditorState): string => {
	const range = state.selection.main;
	return range.empty
		? state.doc.toString().trim()
		: state.doc.sliceString(range.from, range.to).trim();
};

/** The clauses that introduce a table into a statement's scope. */
const SOURCE_KEYWORDS = ["from", "join", "update", "into"];

const tableRefsIn = (
	state: EditorState,
	statement: SyntaxNode,
	defaultSchema: string,
): string[] => {
	const refs: string[] = [];
	let expecting = false;
	for (
		let child = statement.firstChild;
		child !== null;
		child = child.nextSibling
	) {
		const text = state.doc.sliceString(child.from, child.to).toLowerCase();
		if (child.name === "Keyword") {
			expecting = SOURCE_KEYWORDS.includes(text);
			continue;
		}
		if (!expecting) continue;
		expecting = false;
		if (child.name === "Identifier") {
			refs.push(`${defaultSchema}.${text}`);
			continue;
		}
		if (child.name !== "CompositeIdentifier") continue;
		const parts = text.split(".");
		if (parts.length === 2) refs.push(text);
	}
	return refs;
};

/**
 * Unqualified column completion, which `schemaCompletionSource` does not do:
 * it only descends behind a qualifier. This one reads the statement under
 * the cursor, resolves the tables its FROM/JOIN clauses name, and offers
 * their columns wherever a bare column name is legal — which is most of a
 * SELECT list and all of a WHERE clause.
 *
 * It stays silent in the two places the schema source already owns: right
 * after a dot (that is a qualified lookup) and right after FROM or JOIN
 * (that position wants tables, not columns). Duplicate labels collapse to
 * the first table that offered them; `detail` still names that table, which
 * is the honest answer for a name that is ambiguous in SQL as well.
 */
export const inScopeColumnSource =
	(columns: ColumnsBySource, defaultSchema: string): CompletionSource =>
	(context) => {
		const word = context.matchBefore(/[\w$]*/);
		if (word === null) return null;
		if (word.from === word.to && !context.explicit) return null;
		const before = context.state.doc.sliceString(
			Math.max(0, word.from - 1),
			word.from,
		);
		if (before === ".") return null;

		const statement = statementNodeAt(context.state, context.pos);
		if (statement === null) return null;

		const options: Completion[] = [];
		const seen: Record<string, true> = {};
		for (const ref of tableRefsIn(context.state, statement, defaultSchema)) {
			for (const column of columns[ref] ?? []) {
				if (seen[column.label] === true) continue;
				seen[column.label] = true;
				options.push(column);
			}
		}
		if (options.length === 0) return null;
		return { from: word.from, options, validFor: /^[\w$]*$/ };
	};
```

- [x] **Step 5: Move the code palette into one file both languages read**

Create `packages/studio/ui/src/components/code-palette.css`. The four
existing hues and their reasoning come straight out of `json-code.css`; the
new ones are tuned the same way — each keeps its One Light hue angle and
drops lightness until it clears 4.5:1 on `--senly-color-muted` (`#f0f0f2`),
the darker of the two light surfaces these variables paint on.

```css
/*
 * One Light and One Dark Pro, declared once for every code surface in
 * Studio: the JSON viewer (`json-code.css`) and the SQL console's editor
 * (`routes/database/console/editor.css`) both read these and neither
 * defines a colour. A reader who switches themes finds the same grammar in
 * the same roles, and a reader who switches languages finds the same
 * palette.
 *
 * Contrast, measured against the worse light surface (`#f0f0f2`) and the
 * worse dark one (`#212126`): key 4.62/5.02, string 4.62/7.95,
 * number 4.63/6.51, literal 5.37/5.44, keyword 5.37/5.44, type 4.63/9.28,
 * function 4.62/6.78. `type` and `number` share a light value because One
 * Light's two yellows converge once both are dragged to 4.5:1; they stay
 * distinct in dark, where there is room.
 *
 * Comments, operators and punctuation are quiet text rather than grammar
 * colours, so they borrow the muted foreground the rest of the UI uses and
 * need no per-theme override.
 */
:root,
[data-senly-theme="light"] {
	--senly-code-key: #cd2d1e;
	--senly-code-string: #3c793c;
	--senly-code-number: #916301;
	--senly-code-literal: #a626a4;
	--senly-code-keyword: #a626a4;
	--senly-code-type: #916301;
	--senly-code-function: #1f60f0;
	--senly-code-comment: var(--senly-color-muted-foreground, #5f5f6f);
	--senly-code-punctuation: var(--senly-color-muted-foreground, #5f5f6f);
	--senly-code-selection: rgb(19 19 22 / 14%);
}

.dark,
[data-senly-theme="dark"] {
	--senly-code-key: #e06c75;
	--senly-code-string: #98c379;
	--senly-code-number: #d19a66;
	--senly-code-literal: #c678dd;
	--senly-code-keyword: #c678dd;
	--senly-code-type: #e5c07b;
	--senly-code-function: #61afef;
	--senly-code-selection: rgb(255 255 255 / 18%);
}
```

Then replace `packages/studio/ui/src/components/json-code.css:1-36` — the
comment block and both variable blocks — with an import and the element
rule. Everything from line 38 (`.senly-json__key`) down stays as it is,
except the two literal classes, which now read one variable:

```css
/*
 * JSON's half of the shared code palette. The colours live in
 * `code-palette.css`, which the SQL editor reads too — nothing downstream
 * hardcodes a code colour, and the two languages cannot drift apart.
 */
@import "./code-palette.css";

.senly-json {
	display: block;
	font-family: var(--senly-font-mono, ui-monospace, monospace);
	white-space: pre-wrap;
	overflow-wrap: anywhere;
}
```

and, further down, the two rules that used `--senly-code-boolean` and
`--senly-code-null`:

```css
.senly-json__boolean {
	color: var(--senly-code-literal);
}

/* `null` is an absence, not a value: it reads as one when it is italic. */
.senly-json__null {
	color: var(--senly-code-literal);
	font-style: italic;
}
```

- [x] **Step 6: Write the component and its stylesheet**

Create `packages/studio/ui/src/routes/database/console/editor.tsx`.

```tsx
/**
 * The console's SQL editor.
 *
 * CodeMirror is hand-wired rather than wrapped. An `EditorView` is not a
 * React-rendered subtree, so something has to diff the `value` prop against
 * the live document and dispatch only on a real difference;
 * `@uiw/react-codemirror` would stack a second such policy on top of this
 * one and drag the `codemirror` meta-package's basic setup along with it.
 * One effect with `[]` deps owns the view's whole life and destroys it on
 * cleanup, which is exactly what React 19's strict-mode double mount wants:
 * build, destroy, build again. The three push effects below no-op while
 * `view.current` is null, which is the gap between the two.
 *
 * No colour is configured here. `SQL_TAG_STYLES` maps every highlight tag to
 * a class in `editor.css`, and the chrome CodeMirror insists on owning is
 * themed through `var(--senly-color-*)` strings that resolve at paint time.
 * A `data-senly-theme` flip on <html> therefore restyles the editor with no
 * React render and no extension reconfiguration.
 */
import {
	autocompletion,
	closeBrackets,
	closeBracketsKeymap,
	completionKeymap,
} from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import {
	keywordCompletionSource,
	PostgreSQL,
	schemaCompletionSource,
} from "@codemirror/lang-sql";
import {
	bracketMatching,
	HighlightStyle,
	indentOnInput,
	syntaxHighlighting,
} from "@codemirror/language";
import { Compartment, EditorState, Prec } from "@codemirror/state";
import type { Extension } from "@codemirror/state";
import {
	drawSelection,
	EditorView,
	highlightActiveLine,
	highlightActiveLineGutter,
	keymap,
	lineNumbers,
	placeholder,
	rectangularSelection,
} from "@codemirror/view";
import { useEffect, useMemo, useRef } from "react";
import type { ReactElement } from "react";
import { formatDialect, postgresql } from "sql-formatter";

import type { SchemaSnapshot } from "../../../../../src/lanes/database/contract";
import {
	columnsBySource,
	defaultSchemaOf,
	inScopeColumnSource,
	runTarget,
	SQL_TAG_STYLES,
	sqlLanguage,
	sqlNamespace,
	statementAt,
} from "./editor-language";

import "./editor.css";

export type SqlEditorProps = {
	value: string;
	/** Null while the lane's snapshot is in flight; completion degrades to keywords. */
	schema: SchemaSnapshot | null;
	disabled: boolean;
	onChange: (sql: string) => void;
	onRun: (sql: string) => void;
};

/**
 * Chrome only. Every value is a token reference, so this object is written
 * once and paints correctly in both themes; `EditorView.theme`'s generated
 * class is what wins the specificity fight against CodeMirror's defaults.
 */
const chrome = EditorView.theme({
	"&": {
		height: "100%",
		backgroundColor: "transparent",
		color: "var(--senly-color-foreground)",
		fontSize: "var(--senly-text-base)",
	},
	"&.cm-focused": { outline: "none" },
	".cm-scroller": {
		fontFamily: "var(--senly-font-mono)",
		lineHeight: "1.55",
	},
	".cm-content": {
		padding: "8px 0",
		caretColor: "var(--senly-color-foreground)",
	},
	".cm-gutters": {
		backgroundColor: "transparent",
		borderRight: "1px solid var(--senly-color-border)",
		color: "var(--senly-color-disabled-foreground)",
	},
	".cm-activeLine": { backgroundColor: "var(--senly-color-muted)" },
	".cm-activeLineGutter": {
		backgroundColor: "transparent",
		color: "var(--senly-color-muted-foreground)",
	},
	".cm-selectionBackground, &.cm-focused .cm-selectionBackground, .cm-content ::selection":
		{ backgroundColor: "var(--senly-code-selection)" },
	".cm-placeholder": { color: "var(--senly-color-disabled-foreground)" },
	".cm-tooltip": {
		backgroundColor: "var(--senly-color-popover)",
		color: "var(--senly-color-popover-foreground)",
		border: "1px solid var(--senly-color-border)",
		borderRadius: "var(--senly-radius-control)",
		boxShadow: "var(--senly-shadow-floating)",
	},
	".cm-tooltip-autocomplete > ul > li[aria-selected]": {
		backgroundColor: "var(--senly-color-accent)",
		color: "var(--senly-color-accent-foreground)",
	},
	".cm-completionDetail": {
		color: "var(--senly-color-muted-foreground)",
		fontStyle: "normal",
	},
});

/**
 * `formatDialect` and not `format`: the barrel carries every dialect this
 * connector refuses (`unsupported_dialect`, 501) and costs 75 KB gzipped
 * against 20 KB for this one. Tabs, because the repo indents with tabs.
 */
const formatDocument = (view: EditorView): boolean => {
	const current = view.state.doc.toString();
	if (current.trim() === "") return true;
	let formatted = current;
	try {
		formatted = formatDialect(current, {
			dialect: postgresql,
			keywordCase: "upper",
			useTabs: true,
			expressionWidth: 72,
		});
	} catch {
		// A half-typed statement has no parse, and losing the draft to a
		// formatter is worse than an unformatted draft. Leave it alone.
		return true;
	}
	if (formatted === current) return true;
	view.dispatch({
		changes: { from: 0, to: current.length, insert: formatted },
		selection: {
			anchor: Math.min(view.state.selection.main.head, formatted.length),
		},
	});
	return true;
};

export const SqlEditor = ({
	value,
	schema,
	disabled,
	onChange,
	onRun,
}: SqlEditorProps): ReactElement => {
	const host = useRef<HTMLDivElement>(null);
	const view = useRef<EditorView | null>(null);
	const initial = useRef(value);
	const compartments = useRef({
		completion: new Compartment(),
		editable: new Compartment(),
	});
	// The view outlives every render, so its keymap reads the handlers
	// through a ref: closing over the props would run last render's `onRun`.
	const handlers = useRef({ onChange, onRun });

	useEffect(() => {
		handlers.current = { onChange, onRun };
	}, [onChange, onRun]);

	const completion = useMemo<Extension>(() => {
		if (schema === null) return [];
		const defaultSchema = defaultSchemaOf(schema);
		return [
			sqlLanguage.data.of({
				autocomplete: schemaCompletionSource({
					dialect: PostgreSQL,
					schema: sqlNamespace(schema),
					defaultSchema,
				}),
			}),
			sqlLanguage.data.of({
				autocomplete: inScopeColumnSource(
					columnsBySource(schema),
					defaultSchema,
				),
			}),
		];
	}, [schema]);

	useEffect(() => {
		const parent = host.current;
		if (parent === null) return;
		const { completion: completionSlot, editable } = compartments.current;
		const instance = new EditorView({
			parent,
			state: EditorState.create({
				doc: initial.current,
				extensions: [
					lineNumbers(),
					highlightActiveLine(),
					highlightActiveLineGutter(),
					drawSelection(),
					rectangularSelection(),
					history(),
					bracketMatching(),
					indentOnInput(),
					closeBrackets(),
					autocompletion(),
					placeholder("SELECT * FROM …"),
					EditorView.lineWrapping,
					sqlLanguage,
					// Keywords are static; the schema half is reconfigured
					// whenever the snapshot changes.
					sqlLanguage.data.of({
						autocomplete: keywordCompletionSource(PostgreSQL, true),
					}),
					completionSlot.of([]),
					editable.of([]),
					syntaxHighlighting(HighlightStyle.define(SQL_TAG_STYLES)),
					// Highest, because `defaultKeymap` binds Mod-Enter to
					// `insertBlankLine`. `stopPropagation` keeps the event off
					// the document listener the page's own Mod+Enter uses, so a
					// run never fires twice.
					Prec.highest(
						keymap.of([
							{
								key: "Mod-Enter",
								preventDefault: true,
								stopPropagation: true,
								run: (target) => {
									handlers.current.onRun(runTarget(target.state));
									return true;
								},
							},
							{
								key: "Mod-Shift-Enter",
								preventDefault: true,
								stopPropagation: true,
								run: (target) => {
									const found = statementAt(
										target.state,
										target.state.selection.main.head,
									);
									handlers.current.onRun(
										found === null ? runTarget(target.state) : found.sql,
									);
									return true;
								},
							},
							{
								key: "Mod-Shift-f",
								preventDefault: true,
								stopPropagation: true,
								run: formatDocument,
							},
						]),
					),
					keymap.of([
						...closeBracketsKeymap,
						...completionKeymap,
						...historyKeymap,
						...defaultKeymap,
					]),
					EditorView.updateListener.of((update) => {
						if (!update.docChanged) return;
						handlers.current.onChange(update.state.doc.toString());
					}),
					chrome,
				],
			}),
		});
		view.current = instance;
		return () => {
			instance.destroy();
			view.current = null;
		};
	}, []);

	useEffect(() => {
		const instance = view.current;
		if (instance === null) return;
		const current = instance.state.doc.toString();
		// The common case is this render being caused by our own onChange,
		// where dispatching again would reset the cursor mid-keystroke.
		if (current === value) return;
		instance.dispatch({
			changes: { from: 0, to: current.length, insert: value },
			selection: {
				anchor: Math.min(instance.state.selection.main.anchor, value.length),
			},
		});
	}, [value]);

	useEffect(() => {
		const instance = view.current;
		if (instance === null) return;
		instance.dispatch({
			effects: compartments.current.completion.reconfigure(completion),
		});
	}, [completion]);

	useEffect(() => {
		const instance = view.current;
		if (instance === null) return;
		instance.dispatch({
			effects: compartments.current.editable.reconfigure([
				EditorView.editable.of(!disabled),
				EditorState.readOnly.of(disabled),
			]),
		});
	}, [disabled]);

	return (
		<div
			className="sql-editor"
			ref={host}
			data-disabled={disabled}
			aria-label="SQL editor"
		/>
	);
};
```

Create `packages/studio/ui/src/routes/database/console/editor.css`.

```css
/*
 * The SQL half of the shared code palette. Colours come from
 * `code-palette.css`, which the JSON viewer imports too; CodeMirror's own
 * chrome is themed in `editor.tsx` through `EditorView.theme`, because that
 * generated class is the only thing that reliably outranks the library's
 * defaults.
 */
@import "../../../components/code-palette.css";

.sql-editor {
	height: 100%;
	overflow: hidden;
	background: var(--senly-color-card);
}

.sql-editor[data-disabled="true"] {
	opacity: 0.6;
}

.senly-code__keyword {
	color: var(--senly-code-keyword);
	font-weight: 500;
}

.senly-code__type {
	color: var(--senly-code-type);
}

.senly-code__function {
	color: var(--senly-code-function);
}

.senly-code__string {
	color: var(--senly-code-string);
}

.senly-code__number {
	color: var(--senly-code-number);
}

.senly-code__literal {
	color: var(--senly-code-literal);
}

/* A comment is aside from the query, and italic is how that reads. */
.senly-code__comment {
	color: var(--senly-code-comment);
	font-style: italic;
}

/* `$1` in a prepared statement: a hole, painted like a JSON key. */
.senly-code__key {
	color: var(--senly-code-key);
}

.senly-code__punctuation {
	color: var(--senly-code-punctuation);
}
```

- [x] **Step 7: Run the tests**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests/console-editor-language.test.ts ui/tests/json-tokens.test.ts`

Expected: 16 passed (10 in `console-editor-language.test.ts`, 6 in
`json-tokens.test.ts` — the scanner is untouched, and running it here proves
the `json-code.css` edit did not disturb it).

- [x] **Step 8: Look at it**

The editor has no route yet, so mount it from the existing database index
page for the length of this step — `packages/studio/ui/src/routes/database/index.tsx`,
one `<SqlEditor value="" schema={null} disabled={false} onChange={() => {}} onRun={() => {}} />`
and a `useState` for the value. Then, with the connector running:

```sh
bun --filter @senly/studio dev:ui
```

Confirm, in the browser at `http://localhost:4400/database`, that:
`select * from customers where id = $1 -- note` paints keywords, the string,
the `$1` and the comment in distinct colours; the personalization dialog's
theme switch recolours the editor without a reload; `Mod+Shift+F` reformats
and `Mod+Shift+Enter` on a two-statement draft logs only the statement under
the cursor. Then **revert the temporary mount** — `git checkout
packages/studio/ui/src/routes/database/index.tsx` — and leave it out of the
commit. Task 6 gives the editor its real home.

- [x] **Step 9: Commit**

```sh
git add packages/studio/package.json bun.lock packages/studio/ui/src/components/code-palette.css packages/studio/ui/src/components/json-code.css packages/studio/ui/src/routes/database/console/editor-language.ts packages/studio/ui/src/routes/database/console/editor.tsx packages/studio/ui/src/routes/database/console/editor.css packages/studio/ui/tests/console-editor-language.test.ts
git commit -m "feat(studio): sql editor on codemirror 6 with schema-aware completion"
```

---

### Task 6: The console route, the run, and the page shell

**Files:**

- Create: `packages/studio/ui/src/routes/database/console/index.tsx`
- Create: `packages/studio/ui/src/routes/database/console/search.ts`
- Create: `packages/studio/ui/src/routes/database/console/draft.ts`
- Create: `packages/studio/ui/src/routes/database/console/console.css`
- Modify: `packages/studio/ui/src/router.tsx:12-16` (imports), `:56-60` (a new route beside the index route), `:95-99` (the child list)
- Modify: `packages/studio/ui/src/shell/nav.ts:135` (the `sql` item gains a route)
- Modify: `packages/studio/ui/src/lib/database-client.ts:50-57` (two methods on `DatabaseClient`), `:105-156` (a `post` helper beside `request`), `:158-174` (the returned object)
- Modify: `packages/studio/ui/src/lib/queries.ts:36-58` (a `query` key), `:1-30` (imports), append two hooks after `useTableRowCount` (`:157`)
- Modify: `packages/studio/ui/src/routes/database/errors.tsx:16-45` (three codes), `:123-125` (which codes show the lane's message)
- Modify: `packages/studio/ui/src/app.tsx:25-30` (the global mutation toast learns to stand down)
- Test: `packages/studio/ui/tests/console-search.test.ts`

`packages/studio/ui/src/routes/database/client.ts` is **not** modified: it is
eleven lines that build a `DatabaseClient` from the session, and the methods
belong on the type it returns, which lives in `lib/database-client.ts`.

Not touched by this task: `console/editor.tsx` and `console/editor-language.ts`
(Task 5), `console/results.tsx`, `console/explain-tree.tsx`,
`console/explain-view.ts`, `console/export.ts`, `console/export-menu.tsx`
(Tasks 7-9), `console/history.ts`, `console/saved.ts`, `console/pickers.tsx`
(Tasks 10-12), and `routes/database/database.css` (the console has its own
stylesheet).

**Interfaces:**

- Consumes, from the contract (`packages/studio/src/lanes/database/contract.ts`):
  `queryRequestSchema`, `queryResultSchema`, `QueryRequest`, `QueryResult`,
  `DATABASE_LANE_BASE`, `databaseErrorSchema`, `DatabaseErrorCode` — the last
  now including `too_many_statements`, `write_statement` and `cancelled`.
- Consumes, from Task 5: `SqlEditor`, `SqlEditorProps`.
- Consumes, from Tasks 7-9: `QueryResults` from `./results`, props
  `{ result, error, running, onCancel }` exactly as the batch contract
  states. This page never renders `ExplainTree` or the export menu; both are
  inside `QueryResults`.
- Produces:

```ts
// console/draft.ts
export type DraftStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export const consoleScopeKey: (handshake: Handshake) => string;
export const readDraft: (store: DraftStore, scope: string) => string;
export const writeDraft: (
	store: DraftStore,
	scope: string,
	sql: string,
) => void;
export const useSqlDraft: (
	scope: string,
) => { sql: string; setSql: (next: string) => void };

// console/search.ts
export const SHARE_SQL_MAX_CHARS = 1_500;
export const consoleSearchSchema: z.ZodType<{ sql?: string }>;
export type ConsoleSearch = z.infer<typeof consoleSearchSchema>;
export const shareableSearch: (sql: string) => ConsoleSearch;

// console/index.tsx
export const SqlConsolePage: () => ReactElement;

// lib/database-client.ts, on DatabaseClient
runQuery(request: QueryRequest, signal?: AbortSignal): Promise<QueryResult>;
cancelQuery(runId: string, signal?: AbortSignal): Promise<QueryCancelled>;

// lib/queries.ts
export const useRunQuery: (
	client: DatabaseClient,
) => UseMutationResult<QueryResult, Error, QueryRequest>;
export const useCancelQuery: (
	client: DatabaseClient,
) => UseMutationResult<QueryCancelled, Error, string>;
```

The route is `databaseConsoleRoute`, `path: "console"` under
`databaseRoute`, so the URL is `/database/console` and `getRouteApi` addresses
it as `"/database/console"`.

**The URL, and what a shared link carries.** The draft SQL lives in
`localStorage`, keyed by `${handshake.environment}:${handshake.appName}` —
_not_ by `client.id`, which is `${port}:${token.slice(0, 8)}` and changes
every connector run, so keying on it would orphan the draft on every
restart. That is what survives a reload, and it is per app rather than per
browser, so two Senly projects open in the same browser do not overwrite each
other's scratch. The URL carries nothing while you type: a `?sql=` that
tracked every keystroke would push history entries by the hundred and blow
past the safe URL length on the first interesting query.

A share is an explicit act. The toolbar's **Copy link** button writes
`?sql=<encoded>` into a copy of the current URL when the draft is at most
`SHARE_SQL_MAX_CHARS` (1500 — comfortably inside the ~2000-character budget
every browser and chat client honours), and copies the SQL text itself
instead when it is longer, saying which it did. On arrival, `?sql=` is a
**one-shot seed**: the page adopts it into the draft and strips it with a
`replace` navigate, so the next reload reads the draft the reader has since
edited rather than resurrecting the link. The schema self-heals with
`.catch()` like every other search schema in this app
(`routes/database/search.ts:42-59`), so a hand-truncated or over-long `?sql=`
lands on the console with the local draft, never on an error boundary.

Run ids are not in the URL. A `runId` is a client-generated UUID scoped to
one in-flight request on one connector; replaying someone else's means
nothing on another machine, and the results are a live read, not a document.

**The split is draggable.** A SQL console alternates between writing a long
query and reading a wide result, and a fixed ratio serves neither — this is
the one surface in Studio where the reader's attention genuinely moves
between two panes. The divider is a `role="separator"` with `aria-valuenow`
and Arrow-key support, because a mouse-only divider in a keyboard-first app
is a regression; its height is persisted next to the draft.

**Read-only connectors.** `handshake.readOnly` gates nothing on this page.
The console only reads, and it is read-only in a way string matching could
never be: `SqlExecutor.query` opens `begin read only` and
`set local statement_timeout` on one pinned connection
(`packages/studio/src/lanes/database/executor.ts:131`), so Postgres itself
refuses a write. Disabling the console on a read-only connector would remove
the one lane that is safe there. This is written as a comment in the page so
that nobody later "fixes" it by copying the `disabled={handshake.readOnly}`
pattern from `routes/customers/list.tsx:223`.

---

- [x] **Step 1: Write the failing test**

Create `packages/studio/ui/tests/console-search.test.ts`.

```ts
/**
 * The console's two pieces of state that are not React: what a shared link
 * carries, and where the draft lives between reloads. Both are pure, so
 * both are provable without a browser — which is the only kind of UI test
 * this repo keeps.
 */
import { describe, expect, it } from "vitest";

import type { DraftStore } from "../src/routes/database/console/draft";
import {
	consoleScopeKey,
	readDraft,
	writeDraft,
} from "../src/routes/database/console/draft";
import {
	consoleSearchSchema,
	SHARE_SQL_MAX_CHARS,
	shareableSearch,
} from "../src/routes/database/console/search";

const handshake = (appName: string) => ({
	connectorVersion: "0.0.0",
	protocolVersion: "1.0" as const,
	apiVersion: "2026-09-01",
	appName,
	environment: "development" as const,
	readOnly: false,
});

const memoryStore = (): DraftStore & { entries: Map<string, string> } => {
	const entries = new Map<string, string>();
	return {
		entries,
		getItem: (key) => entries.get(key) ?? null,
		setItem: (key, value) => {
			entries.set(key, value);
		},
		removeItem: (key) => {
			entries.delete(key);
		},
	};
};

describe("consoleSearchSchema", () => {
	it("seeds the editor from a shared link", () => {
		expect(consoleSearchSchema.parse({ sql: "select 1" })).toEqual({
			sql: "select 1",
		});
	});

	it("heals a hand-edited link instead of throwing into an error boundary", () => {
		// Over the share cap, and the wrong type: both land on the console
		// with whatever draft is already stored.
		expect(
			consoleSearchSchema.parse({ sql: "x".repeat(SHARE_SQL_MAX_CHARS + 1) }),
		).toEqual({ sql: undefined });
		expect(consoleSearchSchema.parse({ sql: 42 })).toEqual({ sql: undefined });
	});
});

describe("shareableSearch", () => {
	it("carries the query when a link can hold it", () => {
		expect(shareableSearch("select * from customers")).toEqual({
			sql: "select * from customers",
		});
	});

	it("carries nothing when the query is too long for a URL, or empty", () => {
		expect(shareableSearch("x".repeat(SHARE_SQL_MAX_CHARS + 1))).toEqual({
			sql: undefined,
		});
		expect(shareableSearch("   ")).toEqual({ sql: undefined });
	});
});

describe("the console draft", () => {
	it("survives between reloads", () => {
		const store = memoryStore();
		writeDraft(store, "development:shop", "select 1");
		expect(readDraft(store, "development:shop")).toBe("select 1");
	});

	it("clears its slot rather than storing an empty draft", () => {
		const store = memoryStore();
		writeDraft(store, "development:shop", "select 1");
		writeDraft(store, "development:shop", "");
		expect(store.entries.size).toBe(0);
		expect(readDraft(store, "development:shop")).toBe("");
	});

	it("keeps two apps in one browser out of each other's draft", () => {
		const store = memoryStore();
		const shop = consoleScopeKey(handshake("shop"));
		const billing = consoleScopeKey(handshake("billing"));
		writeDraft(store, shop, "select * from orders");
		writeDraft(store, billing, "select * from invoices");
		expect(readDraft(store, shop)).toBe("select * from orders");
		expect(readDraft(store, billing)).toBe("select * from invoices");
	});
});
```

- [x] **Step 2: Run it and watch it fail**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests/console-search.test.ts`

Expected: FAIL — `Failed to resolve import "../src/routes/database/console/draft"`. Neither
`draft.ts` nor `search.ts` exists yet.

- [x] **Step 3: Write the draft store and the search schema**

Create `packages/studio/ui/src/routes/database/console/draft.ts`.

```ts
import { useCallback, useEffect, useState } from "react";

import type { Handshake } from "../../../lib/connector";

/** The slice of `Storage` the draft needs, so a test can supply it. */
export type DraftStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * Which app's draft this is. Deliberately not `client.id`: that is
 * `${port}:${token.slice(0, 8)}` and the connector rotates its token every
 * run, so keying on it would throw the draft away on every restart. The
 * app's name and environment survive a restart and still keep two projects
 * open in one browser apart.
 */
export const consoleScopeKey = (handshake: Handshake): string =>
	`${handshake.environment}:${handshake.appName}`;

const slot = (scope: string): string => `senly-studio.console.draft.${scope}`;

export const readDraft = (store: DraftStore, scope: string): string =>
	store.getItem(slot(scope)) ?? "";

export const writeDraft = (
	store: DraftStore,
	scope: string,
	sql: string,
): void => {
	if (sql === "") {
		store.removeItem(slot(scope));
		return;
	}
	store.setItem(slot(scope), sql);
};

/** How long a pause counts as "stopped typing" before the draft is stored. */
const WRITE_DELAY_MS = 400;

export const useSqlDraft = (
	scope: string,
): { sql: string; setSql: (next: string) => void } => {
	const [sql, setSql] = useState(() => readDraft(window.localStorage, scope));

	// Storing on every keystroke would be a synchronous write per character.
	useEffect(() => {
		const timer = window.setTimeout(() => {
			writeDraft(window.localStorage, scope, sql);
		}, WRITE_DELAY_MS);
		return () => window.clearTimeout(timer);
	}, [sql, scope]);

	return { sql, setSql: useCallback((next: string) => setSql(next), []) };
};
```

Create `packages/studio/ui/src/routes/database/console/search.ts`.

```ts
import * as z from "zod";

/**
 * The console's URL is a seed, not its state.
 *
 * The draft lives in localStorage — a `?sql=` that tracked every keystroke
 * would push a history entry per character and outgrow the address bar on
 * the first interesting query. `?sql=` appears only when the reader presses
 * Copy link, and the page strips it on arrival after adopting it, so a
 * reload shows what they have since typed rather than resurrecting the
 * link.
 *
 * 1500 characters sits inside the ~2000 every browser, chat client and issue
 * tracker handles without truncating. Past that, Copy link copies the SQL
 * itself and says so; a silently clipped query is worse than no link.
 */
export const SHARE_SQL_MAX_CHARS = 1_500;

export const consoleSearchSchema = z.object({
	// Self-healing like every other search schema here: a hand-edited or
	// truncated link lands on the console with the local draft, never on an
	// error boundary.
	sql: z.string().min(1).max(SHARE_SQL_MAX_CHARS).optional().catch(undefined),
});

export type ConsoleSearch = z.infer<typeof consoleSearchSchema>;

export const shareableSearch = (sql: string): ConsoleSearch =>
	sql.trim() === "" || sql.length > SHARE_SQL_MAX_CHARS
		? { sql: undefined }
		: { sql };
```

- [x] **Step 4: Give the client the two new calls**

In `packages/studio/ui/src/lib/database-client.ts`, the `zod` import becomes
a value import (the cancel response needs a schema and the contract ships
none for it), the type imports gain the query types, `DatabaseClient` gains
two methods, a `post` helper joins `request`, and the returned object gains
two entries. The existing `request`, `laneError` and `encodeCountQuery` are
unchanged.

```ts
import * as z from "zod";

import {
	DATABASE_LANE_BASE,
	databaseErrorSchema,
	encodeRowsQuery,
	queryRequestSchema,
	queryResultSchema,
	rowCountSchema,
	rowsPageSchema,
	schemaSnapshotSchema,
	UNARY_OPERATORS,
} from "../../../src/lanes/database/contract";
import type {
	DatabaseErrorCode,
	QueryRequest,
	QueryResult,
	RowCount,
	RowsPage,
	RowsQuery,
	SchemaSnapshot,
} from "../../../src/lanes/database/contract";
```

```ts
/**
 * The cancel route answers `{ cancelled }` and the contract names the shape
 * without exporting a schema for it, so it is parsed here — nothing in this
 * file hands a caller an unparsed payload.
 */
const queryCancelledSchema = z.object({ cancelled: z.boolean() });
export type QueryCancelled = z.infer<typeof queryCancelledSchema>;
```

```ts
export type DatabaseClient = {
	/** Same pairing identity the handshake key uses, so caches drop together. */
	id: string;
	fetchSchemaSnapshot(signal?: AbortSignal): Promise<SchemaSnapshot>;
	fetchRows(query: RowsQuery, signal?: AbortSignal): Promise<RowsPage>;
	/** Exact count for the query's table and filters; paging is irrelevant. */
	fetchRowCount(query: RowsQuery, signal?: AbortSignal): Promise<RowCount>;
	/** SELECT and EXPLAIN only; the lane's transaction is what enforces that. */
	runQuery(request: QueryRequest, signal?: AbortSignal): Promise<QueryResult>;
	/** Asks the connector to cancel the run it is holding under this id. */
	cancelQuery(runId: string, signal?: AbortSignal): Promise<QueryCancelled>;
};
```

Inside `createDatabaseClient`, beside `request`:

```ts
const post = async <T>(
	path: string,
	body: unknown,
	schema: z.ZodType<T>,
	signal: AbortSignal | undefined,
): Promise<T> => {
	let response: Response;
	try {
		response = await fetch(`${client.baseUrl}${path}`, {
			method: "POST",
			headers: {
				"x-studio-token": pairing.token,
				"content-type": "application/json",
			},
			body: JSON.stringify(body),
			signal,
		});
	} catch (error) {
		if (error instanceof DOMException && error.name === "AbortError")
			throw error;
		throw new ConnectorError(
			"unreachable",
			`No connector answered at ${client.target}.`,
		);
	}

	// The dev proxy answers 599 when the connector refused the connection.
	if (import.meta.env.DEV && response.status === 599) {
		throw new ConnectorError(
			"unreachable",
			`No connector answered at ${client.target}.`,
		);
	}
	if (response.status === 401) {
		throw new ConnectorError(
			"unauthorized",
			"The connector rejected the pairing token.",
			401,
		);
	}
	if (response.status === 403 && !(await isLaneError(response.clone()))) {
		throw new ConnectorError(
			"forbidden",
			"The connector rejected this page's origin.",
			403,
		);
	}
	if (!response.ok) return laneError(response, path);

	const parsed = schema.safeParse(await response.json());
	if (!parsed.success) {
		throw new ConnectorError(
			"protocol",
			`The connector's ${path} response did not match the database lane contract.`,
		);
	}
	return parsed.data;
};
```

`post` differs from `request` in one place beyond the verb, and it matters:
the lane's new `write_statement` code is a **403**, the same status the
connector uses for a rejected origin. A 403 carrying the lane's own envelope
is a lane error; a 403 without one is the origin gate. Hence:

```ts
/** A 403 is the origin gate unless it carries the lane's own envelope. */
const isLaneError = async (response: Response): Promise<boolean> => {
	try {
		return databaseErrorSchema.safeParse(await response.json()).success;
	} catch {
		return false;
	}
};
```

And the returned object gains:

```ts
		runQuery: (request, signal) => {
			// The contract validates before the wire, so an over-long or
			// empty draft is refused here in the lane's own vocabulary
			// rather than after a pointless round trip.
			const parsed = queryRequestSchema.safeParse(request);
			if (!parsed.success) {
				return Promise.reject(
					new DatabaseLaneError(
						"invalid_query",
						"This query is longer than the console accepts.",
						400,
					),
				);
			}
			return post(
				`${DATABASE_LANE_BASE}/query`,
				parsed.data,
				queryResultSchema,
				signal,
			);
		},
		cancelQuery: (runId, signal) =>
			post(
				`${DATABASE_LANE_BASE}/cancel`,
				{ runId },
				queryCancelledSchema,
				signal,
			),
```

- [x] **Step 5: Add the query key and the two hooks**

In `packages/studio/ui/src/lib/queries.ts`, import the two new types beside
the existing database ones, add a key under `studioQueryKeys.database` (a
run is a mutation, but the key names the lane root a future history read
would hang from, and keeps the shape of this object honest):

```ts
		/** Runs are mutations; this is the root a run invalidates nothing of. */
		query: (clientId: string): unknown[] => ["database", clientId, "query"],
```

and append after `useTableRowCount`:

```ts
/**
 * A run is a mutation because it is not idempotent in the way a cache entry
 * needs: the same SQL at two moments is two answers, `now()` moves, and a
 * second press of Run must reach the database rather than replay a cached
 * page. It invalidates nothing — reading cannot have changed a row.
 *
 * `meta.surface` is what keeps the app-wide mutation toast
 * (`app.tsx:25-30`) off this one: the console puts a failed run in the
 * results panel, where the reader is already looking, and a toast saying
 * the same thing in the domain lane's words would be a second, wrong
 * surface.
 */
export const useRunQuery = (
	client: DatabaseClient,
): UseMutationResult<QueryResult, Error, QueryRequest> =>
	useMutation({
		mutationKey: studioQueryKeys.database.query(client.id),
		mutationFn: (request: QueryRequest) => client.runQuery(request),
		meta: { surface: "inline" },
	});

/**
 * Cancellation is best-effort and its answer is a fact, not a state: the run
 * itself comes back as `cancelled` (499) through {@link useRunQuery}, which
 * is the error the panel shows. A failure to cancel is silent on purpose —
 * the run is already finishing either way.
 */
export const useCancelQuery = (
	client: DatabaseClient,
): UseMutationResult<QueryCancelled, Error, string> =>
	useMutation({
		mutationFn: (runId: string) => client.cancelQuery(runId),
		meta: { surface: "inline" },
	});
```

Then teach the global toast to stand down, in
`packages/studio/ui/src/app.tsx:25-30`:

```ts
	// A failed write has nowhere on the page to live — the dialog that raised
	// it is closing, and the row it belonged to may be gone — so its one
	// surface is a toast, declared here rather than copied into every hook.
	// Reads keep their in-page `DomainErrorPanel`, which is a different
	// situation: a read that failed still owns the screen. The toast manager
	// is a module singleton, so this reaches the `<Toaster />` the shell
	// already mounts.
	//
	// `meta.surface: "inline"` opts a mutation out: the SQL console's run is
	// a mutation only in TanStack's sense, its failure is the screen's main
	// content, and `explainDomainError` would describe it in the wrong
	// lane's words.
	mutationCache: new MutationCache({
		onError: (error, _variables, _context, mutation) => {
			if (mutation.meta?.surface === "inline") return;
			const copy = explainDomainError(error);
			toast({ title: copy.title, description: copy.body });
		},
	}),
```

- [x] **Step 6: Teach the error panel the three new codes**

`LANE_COPY` in `packages/studio/ui/src/routes/database/errors.tsx` is typed
`Record<DatabaseErrorCode, LaneCopy>`, so the union growing by three makes
this file fail to compile until the entries exist. Add them after
`query_failed`:

```ts
	too_many_statements: {
		title: "Too many statements in one run",
		body: "The console runs at most ten statements per request, so one accidental paste cannot hold a connection for minutes. Select the part you want and run the selection.",
	},
	write_statement: {
		title: "The console reads, it does not write",
		body: "This phase runs SELECT and EXPLAIN. The statement named below writes, so the whole batch was refused before it reached the database — the connection it would have used is opened `begin read only`, and Postgres would have refused it too.",
	},
	cancelled: {
		title: "Run cancelled",
		body: "You stopped this run. Its transaction was rolled back, so nothing it read is half-finished and nothing it touched changed.",
	},
```

and extend the one branch that shows the lane's own message, because
`write_statement`'s message is the part that names the offending statement
and its index (`errors.tsx:123`):

```tsx
{
	code === "query_failed" ||
	code === "write_statement" ||
	code === "too_many_statements" ||
	code === null ? (
		<p className="db-error__detail">{error.message}</p>
	) : null;
}
```

- [x] **Step 7: Write the page and its stylesheet**

Create `packages/studio/ui/src/routes/database/console/index.tsx`.

```tsx
/**
 * The SQL console: an editor over a results panel, with a divider the
 * reader can move.
 *
 * The editor is lazy. It is the only component in Studio that carries a
 * six-figure byte count (CodeMirror plus the Postgres grammar plus the
 * formatter), and the shell's whole reason for choosing CodeMirror over
 * Monaco was a boot budget — so it loads when the console is opened, not
 * when the app starts. Every other route stays eagerly loaded.
 */
import { Button } from "@senly/ui/button";
import { Kbd } from "@senly/ui/kbd";
import { getRouteApi } from "@tanstack/react-router";
import { Link2, Play, Square } from "lucide-react";
import {
	lazy,
	Suspense,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import type { PointerEvent as ReactPointerEvent, ReactElement } from "react";

import { DatabaseLaneError } from "../../../lib/database-client";
import {
	useCancelQuery,
	useRunQuery,
	useSchemaSnapshot,
} from "../../../lib/queries";
import { useConnection } from "../../../shell/connection";
import { useDatabaseClient } from "../client";
import { QueryResults } from "./results";
import { consoleScopeKey, useSqlDraft } from "./draft";
import { shareableSearch } from "./search";

import "./console.css";

const route = getRouteApi("/database/console");

const SqlEditor = lazy(() =>
	import("./editor").then((module) => ({ default: module.SqlEditor })),
);

/** Pixel bounds for the editor pane, so neither half can be dragged away. */
const MIN_EDITOR_HEIGHT = 120;
const MAX_EDITOR_HEIGHT = 720;
const DEFAULT_EDITOR_HEIGHT = 260;
const DRAG_STEP = 24;

const splitSlot = (scope: string): string =>
	`senly-studio.console.split.${scope}`;

const clampHeight = (value: number): number =>
	Math.min(MAX_EDITOR_HEIGHT, Math.max(MIN_EDITOR_HEIGHT, Math.round(value)));

export const SqlConsolePage = (): ReactElement => {
	const client = useDatabaseClient();
	const { handshake } = useConnection();
	const snapshot = useSchemaSnapshot(client);
	const search = route.useSearch();
	const navigate = route.useNavigate();

	const scope = consoleScopeKey(handshake);
	const { sql, setSql } = useSqlDraft(scope);
	const runner = useRunQuery(client);
	const canceller = useCancelQuery(client);
	const runIdRef = useRef("");
	const [notice, setNotice] = useState("");
	const [editorHeight, setEditorHeight] = useState(() => {
		const stored = Number.parseInt(
			window.localStorage.getItem(splitSlot(scope)) ?? "",
			10,
		);
		return Number.isNaN(stored) ? DEFAULT_EDITOR_HEIGHT : clampHeight(stored);
	});
	const shellRef = useRef<HTMLDivElement>(null);

	// A shared link is a seed, not state: adopt it, then strip it, so the
	// next reload shows what the reader has since typed.
	useEffect(() => {
		const seed = search.sql;
		if (seed === undefined) return;
		setSql(seed);
		void navigate({ search: { sql: undefined }, replace: true });
	}, [search.sql, setSql, navigate]);

	useEffect(() => {
		window.localStorage.setItem(splitSlot(scope), String(editorHeight));
	}, [editorHeight, scope]);

	const run = useCallback(
		(text: string): void => {
			const trimmed = text.trim();
			if (trimmed === "") return;
			const runId = crypto.randomUUID();
			runIdRef.current = runId;
			// No timeout or row limit is sent: the lane's defaults are the
			// policy, and a knob here would be a second one.
			runner.mutate({ sql: trimmed, runId });
		},
		[runner],
	);

	const cancel = useCallback((): void => {
		if (runIdRef.current === "") return;
		canceller.mutate(runIdRef.current);
	}, [canceller]);

	const share = useCallback((): void => {
		const target = shareableSearch(sql);
		if (target.sql === undefined) {
			void navigator.clipboard.writeText(sql).then(
				() => setNotice("Too long for a link — the SQL is on your clipboard."),
				() => setNotice("The browser refused the clipboard."),
			);
			return;
		}
		const url = new URL(window.location.href);
		url.search = new URLSearchParams({ sql: target.sql }).toString();
		void navigator.clipboard.writeText(url.toString()).then(
			() => setNotice("Link copied."),
			() => setNotice("The browser refused the clipboard."),
		);
	}, [sql]);

	useEffect(() => {
		if (notice === "") return;
		const timer = window.setTimeout(() => setNotice(""), 4_000);
		return () => window.clearTimeout(timer);
	}, [notice]);

	const startDrag = useCallback((event: ReactPointerEvent): void => {
		const shell = shellRef.current;
		if (shell === null) return;
		event.preventDefault();
		const top = shell.getBoundingClientRect().top;
		const onMove = (moved: PointerEvent): void => {
			setEditorHeight(clampHeight(moved.clientY - top));
		};
		const onUp = (): void => {
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
		};
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
	}, []);

	const error = runner.error instanceof DatabaseLaneError ? runner.error : null;

	return (
		<div
			className="sql-console"
			ref={shellRef}
			// The row height is written inline rather than through a custom
			// property: `CSSProperties` has no room for one without an `as`,
			// and the grid template is the thing that actually changes.
			style={{ gridTemplateRows: `auto ${editorHeight}px auto 1fr` }}
		>
			<header className="sql-console__bar">
				<Button
					size="sm"
					onClick={() => run(sql)}
					// `handshake.readOnly` deliberately gates nothing here. The
					// console only reads, and it reads inside the lane's
					// `begin read only` transaction, so a read-only connector is
					// exactly where it is most useful. Do not copy the
					// `disabled={handshake.readOnly}` pattern from the customers
					// pages onto this button.
					disabled={runner.isPending || sql.trim() === ""}
				>
					<Play size={14} aria-hidden="true" />
					Run
					<Kbd>Mod+Enter</Kbd>
				</Button>
				<Button
					size="sm"
					variant="outline"
					onClick={cancel}
					disabled={!runner.isPending}
				>
					<Square size={14} aria-hidden="true" />
					Cancel
				</Button>
				{/* Tasks 10-12 mount the history and saved-query pickers here. */}
				<Button
					size="sm"
					variant="ghost"
					onClick={share}
					disabled={sql.trim() === ""}
				>
					<Link2 size={14} aria-hidden="true" />
					Copy link
				</Button>
				<span className="sql-console__notice" role="status">
					{notice}
				</span>
			</header>

			<section className="sql-console__editor">
				<Suspense
					fallback={
						<div className="sql-console__editor-loading" aria-hidden="true" />
					}
				>
					<SqlEditor
						value={sql}
						schema={snapshot.data ?? null}
						disabled={runner.isPending}
						onChange={setSql}
						onRun={run}
					/>
				</Suspense>
			</section>

			<div
				className="sql-console__divider"
				role="separator"
				aria-orientation="horizontal"
				aria-label="Resize the editor"
				aria-valuenow={editorHeight}
				aria-valuemin={MIN_EDITOR_HEIGHT}
				aria-valuemax={MAX_EDITOR_HEIGHT}
				tabIndex={0}
				onPointerDown={startDrag}
				onKeyDown={(event) => {
					// A mouse-only divider in a keyboard-first app is a bug.
					if (event.key === "ArrowUp") {
						event.preventDefault();
						setEditorHeight((height) => clampHeight(height - DRAG_STEP));
					} else if (event.key === "ArrowDown") {
						event.preventDefault();
						setEditorHeight((height) => clampHeight(height + DRAG_STEP));
					}
				}}
			/>

			<section className="sql-console__results">
				<QueryResults
					result={runner.data ?? null}
					error={error}
					running={runner.isPending}
					onCancel={cancel}
				/>
			</section>
		</div>
	);
};
```

Create `packages/studio/ui/src/routes/database/console/console.css`.

```css
/*
 * The console's page shell: a toolbar, a resizable editor, a divider and the
 * results. The four rows are one grid; the page overrides the editor row
 * inline as the divider moves, so a drag is a style recalculation and not a
 * React layout pass.
 *
 * Tasks 7-9 append below this line.
 */
.sql-console {
	display: grid;
	/* Overridden inline while the divider moves; this is the first paint. */
	grid-template-rows: auto 260px auto 1fr;
	height: 100%;
	min-height: 0;
	background: var(--senly-color-background);
}

.sql-console__bar {
	display: flex;
	gap: 8px;
	align-items: center;
	padding: 8px 12px;
	border-bottom: 1px solid var(--senly-color-border);
}

.sql-console__notice {
	margin-left: auto;
	color: var(--senly-color-muted-foreground);
	font-size: var(--senly-text-sm);
}

.sql-console__editor,
.sql-console__results {
	min-height: 0;
	overflow: hidden;
}

.sql-console__editor-loading {
	height: 100%;
	background: var(--senly-color-card);
}

.sql-console__divider {
	height: 6px;
	cursor: row-resize;
	background: var(--senly-color-border);
	transition: background var(--senly-duration-control) var(--senly-ease-control);
}

.sql-console__divider:hover,
.sql-console__divider:focus-visible {
	background: var(--senly-color-ring);
	outline: none;
}
```

- [x] **Step 8: Register the route and the nav entry**

In `packages/studio/ui/src/router.tsx`, add the import beside the other
database imports (alphabetical, so after `DatabaseIndexPage`):

```tsx
import { consoleSearchSchema } from "./routes/database/console/search";
import { SqlConsolePage } from "./routes/database/console/index";
```

the route, after `databaseIndexRoute`:

```tsx
const databaseConsoleRoute = createRoute({
	getParentRoute: () => databaseRoute,
	path: "console",
	// `?sql=` self-heals, so a truncated shared link opens the console on
	// the local draft instead of an error boundary.
	validateSearch: (input: Record<string, unknown>) =>
		consoleSearchSchema.parse(input),
	component: SqlConsolePage,
});
```

and the child list, with the static segment written before `$table` so the
ranking is visible rather than merely relied upon:

```tsx
	databaseRoute.addChildren([
		databaseIndexRoute,
		databaseConsoleRoute,
		databaseTableRoute,
	]),
```

In `packages/studio/ui/src/shell/nav.ts:135`, the placeholder becomes a
destination:

```ts
			{
				id: "sql",
				label: "SQL",
				icon: TerminalIcon,
				to: "/database/console",
			},
```

- [x] **Step 9: Run the tests**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests`

Expected: 7 passed in `console-search.test.ts`, and the rest of `ui/tests`
unchanged — `console-editor-language.test.ts` (10), `json-tokens.test.ts`,
`customers-format.test.ts`, `customers-search.test.ts`, `pairing.test.ts`,
`customer-write-form.test.ts` and `domain-writes.test.ts` all still passing.

- [x] **Step 10: Run the console against a real database**

```sh
newgrp docker <<'SH'
SENLY_STUDIO=1 bun --filter @senly/studio dev:ui
SH
```

With the connector paired, open `http://localhost:4400/database/console` and
confirm each of these, because they are the parts no unit test reaches:

1. The nav's **SQL** entry navigates here and the entry is marked active.
2. `select * from ` opens the completion popup with the snapshot's tables;
   `select c.` after `from customers c` offers customers' columns.
3. `Mod+Enter` runs; with two statements selected, only the selection runs.
4. Pressing Run on `select pg_sleep(20)` and then Cancel surfaces the
   `cancelled` copy from `errors.tsx`, and **exactly one** surface shows it
   — the results panel, with no toast. (That is the `meta.surface` change in
   Step 5; a toast here means it was missed.)
5. `insert into customers default values` surfaces `write_statement` with the
   statement's index in the detail line, and the connector is still usable
   afterwards.
6. Copy link on a short query produces a URL that, pasted into a new tab,
   opens the console with that SQL and an address bar with no `?sql=`.
7. Reload with a draft typed: the draft is still there.
8. Drag the divider, reload: the split is where it was left. Focus it and
   press Arrow Up/Down: it moves.
9. `Mod+K` opens the command palette while the editor has focus, and `/`
   types a slash into the editor instead of jumping to the table filter.
10. Switch themes from the personalization dialog: SQL and the JSON cell
    popover recolour together.

- [x] **Step 11: Commit**

```sh
git add packages/studio/ui/src/routes/database/console/index.tsx packages/studio/ui/src/routes/database/console/search.ts packages/studio/ui/src/routes/database/console/draft.ts packages/studio/ui/src/routes/database/console/console.css packages/studio/ui/src/router.tsx packages/studio/ui/src/shell/nav.ts packages/studio/ui/src/lib/database-client.ts packages/studio/ui/src/lib/queries.ts packages/studio/ui/src/routes/database/errors.tsx packages/studio/ui/src/app.tsx packages/studio/ui/tests/console-search.test.ts
git commit -m "feat(studio): sql console route with run, cancel and shareable drafts"
```

## Tasks 7-9 — results, the plan tree, export

These three tasks own the answer half of the console: what a run returned,
what the planner did, and how the reader gets it out. The editor, the routes
and the run/cancel plumbing are Tasks 1-6.

**Files this slice touches, and nothing else:**

- Create: `packages/studio/ui/src/routes/database/console/results-view.ts`
- Create: `packages/studio/ui/src/routes/database/console/results.tsx`
- Create: `packages/studio/ui/src/routes/database/console/explain-view.ts`
- Create: `packages/studio/ui/src/routes/database/console/explain-tree.tsx`
- Create: `packages/studio/ui/src/routes/database/console/export.ts`
- Create: `packages/studio/ui/src/routes/database/console/export-menu.tsx`
- Create: `packages/studio/ui/tests/console-results-view.test.ts`
- Create: `packages/studio/ui/tests/console-explain-view.test.ts`
- Create: `packages/studio/ui/tests/console-export.test.ts`
- Modify: `packages/studio/ui/src/routes/database/console/console.css` — **created
  by Task 6**, which ends the file with a `/* Tasks 7-9 append below */`
  marker. Every rule below goes under that marker; nothing above it moves.

Not touched by this slice, confirmed with the agents that own them:
`console/index.tsx`, `console/editor.tsx`, `console/editor-language.ts`,
`console/editor.css`, `router.tsx`, `routes/database/errors.tsx`,
`routes/database/toolbar.tsx`, `routes/database/database.css`,
`lib/queries.ts`, `lib/database-client.ts`, and every file under
`packages/studio/src`. If a diff in Tasks 7-9 reaches one of those, it is
wrong — the results panel is a leaf consumer of the contract Main owns.

There is no barrel file in `console/`; every import is an explicit path.

---

### Notes on the fixed contract, read off the repo at HEAD of 2026-09-12

**1. `DataGrid` needs four pieces of column metadata the console cannot
have.** `DataGridColumn` is `{ id, header, dataType, isPrimaryKey, nullable,
foreignKey }` (`packages/studio/ui/src/components/data-grid.tsx:38-45`). The
explorer fills them from `TableMeta` (`routes/database/table.tsx:113-135`).
A console statement is arbitrary SQL: `StatementResult` carries
`columns: string[]` and nothing else, because a join, a `union` or a bare
expression has no `TableMeta` to look up. The bridge is stated in Task 7 and
its consequences are named there rather than papered over.

**2. The grid's header always offers a sort cycle.** `cycleSort`
(`data-grid.tsx:300-313`) fires `onSortChange` on every header click and the
header renders an `ArrowUp`/`ArrowDown`/`ChevronsUpDown` affordance
unconditionally — there is no prop that makes it inert. So the console either
honours a sort or ships a control that lies. Task 7 sorts the materialised
page in the client and says, in the panel's own copy, that a sort over a
capped result reorders only the rows on screen.

**3. `CellValueView` decides most of its rendering from the value, not from
`dataType`.** NULL, boolean, number, `CellBytes` and structured (json/array)
cells all branch on the value (`components/cell-value.tsx:106-143`); only the
timestamp reformat and the numeric right-alignment read `dataType`
(`:145-158`). That is why a json cell looks identical in the console and the
explorer with no extra work, and exactly what `dataType: "unknown"` costs.

**4. `kind: "explain"` carries its node array in the statement's single
cell.** `statementResultSchema` has no field for `ExplainNode[]`, and
`parseExplainJson` lives in the connector's `lanes/database/run.ts`, which is
not browser-safe. Agreed with the agent writing the server slice, and
confirmed by it verbatim: a statement classified `explain` comes back as
`columns: ["plan"]`, `rows: [[nodes]]` — one row, one cell, the cell being the
`ExplainNode[]` the server produced — `rowCount: nodes.length`,
`truncated: false`. An `ExplainNode[]` is a legal `CellValue` (an array of
objects whose members are strings, numbers, nulls and arrays), so this needs
no contract change. The UI validates the cell with
`explainNodeSchema.array().safeParse` at the boundary — it does not trust it,
and it does not duplicate the server's parser.

The same agent confirmed the node semantics this slice's arithmetic depends
on: `actualMs` is **inclusive** wall time in ms with postgres' per-loop
`Actual Total Time` already multiplied by `Actual Loops`; `rowsPlanned` and
`rowsActual` are pg's per-loop `Plan Rows` / `Actual Rows` left exactly as
reported; `costTotal` is `Total Cost`; `Actual Loops` appears in `detail` as
`Loops: N` when N > 1; `Planning Time` / `Execution Time` are `detail` lines
on the root node only. When the reader types `EXPLAIN SELECT …` without
`FORMAT JSON`, the server's parse fails and it downgrades the statement to
`kind: "rows"` with the driver's own text lines — so `kind: "explain"` always
means "the cell is a node array", and the UI's `safeParse` failure branch
covers connector/UI version drift, not the plain-text case.

**5. `oxlint.config.ts` does not match the brief on two rules.** The nine
`error`-level anti-slop rules are `no-array-filter-map`,
`no-reduce-accumulator-copy`, `no-module-mocking`, `no-object-parameters`,
`no-reflect-apply`, `no-reflect-get`, `no-shape-in-symbol-names`,
`no-unknown-type-aliases` and `no-widen-then-assert`
(`oxlint.config.ts:48-64`). `require-safety-comment-for-type-assertion` and
`no-runtime-typeof` are **`warn`**, not error — which is why
`components/cell-value.tsx` and `components/cell-text.ts` can branch on
`typeof` today. The code below still avoids both: there is not one `as` and
not one `typeof` in Tasks 7-9. `flatText` in Task 9 does the job with
`isCellBytes` / `isStructuredCell` plus `String(value)`, which is shorter than
the typeof ladder it replaces.

`Buffer` is banned in `packages/**/src` (`oxlint.config.ts:91-109`), so the
base64→hex decode in Task 9 uses `atob` and `charCodeAt`.

**6. The plan fixtures in Task 8 are real.** They were captured from
`postgres:16-alpine` with `EXPLAIN (ANALYZE, FORMAT JSON)` against a seeded
40,000-row `orders` / 5,000-row `customers` pair; the raw JSON is reproduced
in Task 8 Step 1 above the fixture derived from it, so an implementer can
check the derivation by eye.

---

### Task 7: The results panel

**Files:**

- Create: `packages/studio/ui/src/routes/database/console/results-view.ts` — the pure half
- Create: `packages/studio/ui/src/routes/database/console/results.tsx` — the panel
- Modify: `packages/studio/ui/src/routes/database/console/console.css` — append under Task 6's `/* Tasks 7-9 append below */` marker
- Test: `packages/studio/ui/tests/console-results-view.test.ts`

**Interfaces:**

- Consumes: `QueryResult`, `StatementResult`, `CellValue` from
  `packages/studio/src/lanes/database/contract.ts` (Task 1); `DataGrid`,
  `DataGridColumn`, `DataGridSort` from
  `packages/studio/ui/src/components/data-grid.tsx:38-60`; `isCellBytes`,
  `isStructuredCell` from `packages/studio/ui/src/components/cell-text.ts:90-100`;
  `DatabaseLaneError` from `packages/studio/ui/src/lib/database-client.ts:38`;
  `DatabaseErrorPanel` from `packages/studio/ui/src/routes/database/errors.tsx:86`
  (`{ error: Error; onRetry?: () => void; children?: ReactNode }`).
- Produces, from `results-view.ts`:
  - `uniqueColumnNames(columns: string[]): string[]`
  - `consoleGridColumns(columns: string[]): DataGridColumn[]`
  - `compareCells(left: CellValue, right: CellValue): number`
  - `sortRows(rows: CellValue[][], columnIndex: number, direction: "asc" | "desc"): CellValue[][]`
  - `sortColumnIndex(columns: DataGridColumn[], sort: DataGridSort | null): number`
  - `rowCountLabel(statement: StatementResult): string`
  - `truncationNotice(statement: StatementResult, sorted: boolean): string | null`
  - `statementSummary(sql: string): string`
- Produces, from `results.tsx`:
  - `QueryResultsProps = { result: QueryResult | null; error: DatabaseLaneError | null; running: boolean; onCancel: () => void }`
  - `QueryResults(props: QueryResultsProps): ReactElement` — the component
    `console/index.tsx` (Task 6) renders.
  - the internal constructs Tasks 8 and 9 anchor on: `StatementPanel` (Task 8
    adds the plan branch) and `ResultsBar` (Task 9 mounts the export menu).
- `uniqueColumnNames` is imported by Task 9's `export.ts`, so all three
  formats and the grid agree on one header row. It lives here because this
  task lands first.

**Why tabs, and not a stack or a picker**

One statement — the overwhelmingly common case — renders **no strip at all**.
The grid gets the entire panel and the reader pays nothing for a selector over
a set of one.

Two to ten statements get a strip of small tabs, one per statement, each
showing its ordinal and its row count, reusing the `.db-tabs` /
`.db-tabs__tab` classes the explorer toolbar already defines
(`routes/database/toolbar.tsx:312-327`, `database.css`). For a six-statement
run, the whole outcome of the run is legible without a click: six numbers, six
counts, and the first line of each statement in its `title`.

The two alternatives were rejected for concrete reasons, not taste:

- **A stacked list of six grids.** `DataGrid` owns a scroll container, a
  `ResizeObserver`, a `useVirtualizer` and an arrow-key handler that assumes
  it owns the viewport (`data-grid.tsx:179-188, :246-254, :329-393`). Six of
  them means six of each, six competing arrow-key targets, and a sixth of the
  vertical room for the one grid the reader is reading — the virtualised
  height is the whole value of the component.
- **A `<Select>` picker.** It hides the number of statements and their
  outcomes behind a click. After a six-statement run the reader's first
  question is "did they all come back", and a strip answers it; a picker makes
  them shop for the answer.

Tabs are `Button`s inside a `<nav>`, so Tab reaches them and Enter activates
them with no extra keyboard code. The run hotkeys belong to Task 6.

**What an `empty` statement renders as**

Not a grid with no rows — an empty grid claims the statement returned a shape
with nothing in it, which is a different fact. `kind: "empty"` (and the
degenerate `columns.length === 0`) renders a two-line panel: **No result set**,
then "This statement returned no columns, so there is nothing to show", plus
the time it took. A `kind: "rows"` statement with `rowCount === 0` is the
other case and does render the grid, headers and all, with the grid's own
`emptyMessage`: the columns are real information.

**What `truncated: true` has to say**

`truncated` means the `QUERY_ROWS_MAX` cap bit. It does **not** mean the result
is that size, and a bare `500 rows` would assert exactly that. Three things
enforce the distinction, and the number never appears alone:

1. The counter reads `500+ rows` — never `500 rows`. `rowCountLabel` has no
   branch that can print a capped count without the `+`.
2. A `Badge` beside it reads `capped at 500`.
3. A notice line above the grid: _"Showing the first 500 rows — the console
   stops there. There are more rows than these; this is a cap, not the size of
   the result."_ When a client sort is active it gains a second sentence:
   _"Sorting reorders only these 500 rows, not the whole result."_ That
   sentence matters more than the rest: a sorted capped page looks exactly
   like a top-N and is not one.

Task 9's export menu repeats the cap in its own label, because the file is
capped too.

**The column-metadata gap, and the bridge**

`DataGridColumn` wants `dataType`, `isPrimaryKey`, `nullable` and
`foreignKey`; the console has names and values. The bridge is
`consoleGridColumns`: `dataType: "unknown"`, `isPrimaryKey: false`,
`nullable: true`, `foreignKey: null`. `"unknown"` is not invented for this —
it is the string the explorer itself uses for a column missing from its
snapshot (`routes/database/table.tsx:130`), so `compactType` and
`CellValueView` already handle it.

What the reader loses, precisely:

- a `timestamptz` column prints the driver's own text instead of
  `formatTimestamp`'s `2026-09-01 09:00:00Z` (`cell-value.tsx:145-154`);
- a numeric arriving as text (`numeric`, `int8`) is left-aligned instead of
  tabular (`:156-168`);
- the header shows no type chip.

What the reader does **not** lose: NULL, booleans, numbers, `bytea` and
json/array cells render identically to the explorer, because
`CellValueView` decides those from the value. A json column looks the same in
both surfaces, `StructuredCell` popover and all.

Closing the gap needs `types: string[]` on `statementResultSchema`, fed from
pg's `RowDescription.dataTypeID` through a `pg_type` lookup. That is connector
work and a contract change; it is named here as the follow-up and is not
attempted in this phase.

The other half of the bridge is duplicate names. A join can return two columns
called `id`; a table cannot, so the explorer never meets this. The grid keys
its sizing map and react-table keys its column model by `column.id`
(`data-grid.tsx:204-239`), so two `id` columns would make one drag resize
both. `uniqueColumnNames` gives the first occurrence the bare name and numbers
the rest — `id`, `id#2` — and steps over a suffix that is already taken.

**Telemetry, in the toolbar's existing idiom**

Per-statement `tookMs` and whole-run `totalMs` use the classes the explorer
toolbar already ships — `.db-toolbar__took` and `.db-toolbar__range`, which
`database.css:385-398` styles as 12px/16px tabular monospace in
`--senly-color-muted-foreground` — and the same `Math.round(tookMs)}ms` form
and `title` idiom as `toolbar.tsx:353-357`. Row counts use one
`new Intl.NumberFormat()` at module scope, as `toolbar.tsx:49` does. The
`totalMs` figure is shown only when there is more than one statement; for a
single statement it would restate `tookMs` to within a millisecond.

**Cancel**

While `running`, an outline `Cancel` button sits in the results bar wired
straight to `onCancel`. A run with a previous result keeps that result on
screen with the grid's own busy bar (`isFetching`), so cancelling returns the
reader to what they had rather than to an empty panel. With no previous
result, the panel shows skeleton rows and the same button.

---

- [x] **Step 1: Write the failing test**

Create `packages/studio/ui/tests/console-results-view.test.ts`:

```ts
import { describe, expect, it } from "vitest";

import type {
	CellValue,
	StatementResult,
} from "../../src/lanes/database/contract";
import {
	consoleGridColumns,
	rowCountLabel,
	sortColumnIndex,
	sortRows,
	statementSummary,
	truncationNotice,
} from "../src/routes/database/console/results-view";

const statement = (patch: Partial<StatementResult>): StatementResult => ({
	index: 0,
	sql: "select 1",
	kind: "rows",
	columns: ["one"],
	rows: [[1]],
	rowCount: 1,
	truncated: false,
	tookMs: 3.5,
	...patch,
});

describe("uniqueColumnNames, through the grid columns it feeds", () => {
	it("numbers a repeated column so one drag resizes one column", () => {
		// A join returns two `id`s; the grid keys sizing by `column.id`.
		expect(
			consoleGridColumns(["id", "email", "id"]).map((column) => column.id),
		).toEqual(["id", "email", "id#2"]);
	});

	it("steps over a suffix the statement already used", () => {
		expect(
			consoleGridColumns(["id", "id#2", "id"]).map((column) => column.id),
		).toEqual(["id", "id#2", "id#3"]);
	});

	it("keeps the header the reader's own name, suffix and all", () => {
		const columns = consoleGridColumns(["total", "total"]);
		expect(columns.map((column) => column.header)).toEqual([
			"total",
			"total#2",
		]);
	});
});

describe("consoleGridColumns", () => {
	it("has no type metadata to give and says unknown rather than guessing", () => {
		// `unknown` is the explorer's own fallback for a column its snapshot
		// is missing (routes/database/table.tsx:130), so nothing new is
		// invented for the console.
		expect(consoleGridColumns(["region"])).toEqual([
			{
				id: "region",
				header: "region",
				dataType: "unknown",
				isPrimaryKey: false,
				nullable: true,
				foreignKey: null,
			},
		]);
	});
});

describe("sortRows", () => {
	const rows: CellValue[][] = [
		[10, "b"],
		[2, "a"],
		[null, "c"],
		[33, "a"],
	];

	it("sorts numbers numerically rather than as text", () => {
		expect(sortRows(rows, 0, "asc").map((row) => row[0])).toEqual([
			2,
			10,
			33,
			null,
		]);
	});

	it("keeps NULL last in both directions, because absence is not a value", () => {
		expect(sortRows(rows, 0, "desc").map((row) => row[0])).toEqual([
			33,
			10,
			2,
			null,
		]);
	});

	it("keeps the database's order for equal keys", () => {
		// `[2, "a"]` came back before `[33, "a"]`, and a stable sort on the
		// text column must not reorder them.
		expect(sortRows(rows, 1, "asc").map((row) => row[0])).toEqual([
			2,
			33,
			10,
			null,
		]);
	});

	it("orders a mixed column by kind before value, so the sort is total", () => {
		// A `union` or a json field can put a number, a string and an object
		// in one column; comparing them has to be deterministic.
		const mixed: CellValue[][] = [
			[{ a: 1 }],
			["text"],
			[7],
			[true],
			[{ $bytes: "AQI=", length: 2 }],
		];
		expect(sortRows(mixed, 0, "asc")).toEqual([
			[7],
			[true],
			["text"],
			[{ $bytes: "AQI=", length: 2 }],
			[{ a: 1 }],
		]);
	});
});

describe("sortColumnIndex", () => {
	it("finds the sorted column and reports -1 for one this result lacks", () => {
		const columns = consoleGridColumns(["id", "email"]);
		expect(
			sortColumnIndex(columns, { column: "email", direction: "asc" }),
		).toBe(1);
		expect(sortColumnIndex(columns, { column: "gone", direction: "asc" })).toBe(
			-1,
		);
		expect(sortColumnIndex(columns, null)).toBe(-1);
	});
});

describe("rowCountLabel", () => {
	it("counts rows, singular and plural, and names the empty case", () => {
		expect(rowCountLabel(statement({ rowCount: 0, rows: [] }))).toBe("No rows");
		expect(rowCountLabel(statement({ rowCount: 1 }))).toBe("1 row");
		expect(rowCountLabel(statement({ rowCount: 1204 }))).toBe("1,204 rows");
	});

	it("never prints a capped count as a plain total", () => {
		// The cap bit; 500 is where the console stopped reading, not the size
		// of the result, and the label may not claim otherwise.
		expect(rowCountLabel(statement({ rowCount: 500, truncated: true }))).toBe(
			"500+ rows",
		);
	});
});

describe("truncationNotice", () => {
	it("says nothing when the result is whole", () => {
		expect(truncationNotice(statement({ rowCount: 12 }), false)).toBeNull();
	});

	it("says the number is a cap, not a size", () => {
		const notice = truncationNotice(
			statement({ rowCount: 500, truncated: true }),
			false,
		);
		expect(notice).toContain("first 500 rows");
		expect(notice).toContain("a cap, not the size of the result");
	});

	it("warns that a client sort only reorders the rows it has", () => {
		const notice = truncationNotice(
			statement({ rowCount: 500, truncated: true }),
			true,
		);
		expect(notice).toContain("reorders only these 500 rows");
	});
});

describe("statementSummary", () => {
	it("reduces a statement to one line of readable text", () => {
		expect(
			statementSummary("  select *\n  from customers\n  where id = 1 "),
		).toBe("select *");
	});

	it("truncates a line too long for a tab's tooltip", () => {
		const summary = statementSummary(`select ${"column_name, ".repeat(20)}1`);
		expect(summary).toHaveLength(80);
		expect(summary.endsWith("…")).toBe(true);
	});
});
```

- [x] **Step 2: Run it and watch it fail**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests/console-results-view.test.ts`
Expected: FAIL — `Failed to resolve import "../src/routes/database/console/results-view"`; the module does not exist yet.

- [x] **Step 3: Implement the pure half**

Create `packages/studio/ui/src/routes/database/console/results-view.ts`:

```ts
/**
 * The pure half of the console's results panel: how an arbitrary statement's
 * columns become grid columns, how its rows sort in the client, and what the
 * row counter is allowed to claim.
 *
 * `ui/tests` has no DOM harness by choice, so every rule lives here and the
 * component beside it stays wiring.
 */
import type {
	CellValue,
	StatementResult,
} from "../../../../src/lanes/database/contract";
import { isCellBytes, isStructuredCell } from "../../components/cell-text";
import type { DataGridColumn, DataGridSort } from "../../components/data-grid";

const COUNT = new Intl.NumberFormat();

/** A tab's tooltip gets one line; past this it is cut with an ellipsis. */
const SUMMARY_LIMIT = 80;

/**
 * A join can return two columns called `id`; a table cannot, which is why the
 * explorer never meets this. The grid keys its sizing map and react-table
 * keys its column model by `column.id` (data-grid.tsx:204-239), so a repeat
 * would make one drag resize two columns. The first occurrence keeps the bare
 * name — the common case reads unchanged — and later ones are numbered from
 * two, stepping over a suffix the statement already used itself. The export's
 * json keys use the same names, so all three formats and the grid agree on
 * one header row.
 */
export const uniqueColumnNames = (columns: string[]): string[] => {
	const taken: Record<string, true> = {};
	const unique: string[] = [];
	for (const column of columns) {
		let candidate = column;
		let attempt = 1;
		while (taken[candidate] === true) {
			attempt += 1;
			candidate = `${column}#${attempt}`;
		}
		taken[candidate] = true;
		unique.push(candidate);
	}
	return unique;
};

/**
 * The console has no schema metadata for an arbitrary statement: the wire
 * carries `columns: string[]` and nothing else, because a join or an
 * expression has no `TableMeta` to look up. `"unknown"` is the same fallback
 * the explorer uses for a column missing from its snapshot
 * (routes/database/table.tsx:130), so `compactType` and `CellValueView`
 * already handle it. The cost is the timestamp reformat and the numeric
 * alignment, both of which read `dataType`; everything `CellValueView`
 * decides from the value — NULL, booleans, numbers, bytes, json — is
 * unaffected, which is why a json cell looks the same here as in the explorer.
 */
export const consoleGridColumns = (columns: string[]): DataGridColumn[] =>
	uniqueColumnNames(columns).map((name) => ({
		id: name,
		header: name,
		dataType: "unknown",
		isPrimaryKey: false,
		nullable: true,
		foreignKey: null,
	}));

/**
 * Kind first, value second. One column of a result can hold a number, a
 * string and an object at once — a `union`, a `case`, a json field — and a
 * comparison across kinds has to be total or the sort is not a sort.
 */
const KIND_NUMBER = 0;
const KIND_BOOLEAN = 1;
const KIND_TEXT = 2;
const KIND_BYTES = 3;
const KIND_STRUCTURED = 4;

const kindOf = (value: CellValue): number => {
	if (Number.isFinite(value)) return KIND_NUMBER;
	if (value === true || value === false) return KIND_BOOLEAN;
	if (isCellBytes(value)) return KIND_BYTES;
	if (isStructuredCell(value)) return KIND_STRUCTURED;
	return KIND_TEXT;
};

const textOf = (value: CellValue): string => {
	if (isCellBytes(value)) return value.$bytes;
	if (isStructuredCell(value)) return JSON.stringify(value);
	return String(value);
};

/** NULL never reaches here: `sortRows` partitions it out first. */
export const compareCells = (left: CellValue, right: CellValue): number => {
	const leftKind = kindOf(left);
	const rightKind = kindOf(right);
	if (leftKind !== rightKind) return leftKind - rightKind;
	if (leftKind === KIND_NUMBER) return Number(left) - Number(right);
	if (leftKind === KIND_BOOLEAN) return Number(left) - Number(right);
	return textOf(left).localeCompare(textOf(right));
};

/**
 * The console's page is the whole result the client has — capped, and the cap
 * is stated beside it — so sorting it here is truthful rather than a guess at
 * what the database would have returned. NULL sorts last in both directions:
 * it is absence, not the smallest value. `Array.prototype.sort` is stable, so
 * equal keys keep the order the database chose.
 */
export const sortRows = (
	rows: CellValue[][],
	columnIndex: number,
	direction: "asc" | "desc",
): CellValue[][] => {
	const present: CellValue[][] = [];
	const absent: CellValue[][] = [];
	for (const row of rows) {
		if ((row[columnIndex] ?? null) === null) absent.push(row);
		else present.push(row);
	}
	const sign = direction === "asc" ? 1 : -1;
	present.sort(
		(left, right) =>
			sign *
			compareCells(left[columnIndex] ?? null, right[columnIndex] ?? null),
	);
	return [...present, ...absent];
};

/** Where the sorted column sits in the row arrays, or -1 when it is gone. */
export const sortColumnIndex = (
	columns: DataGridColumn[],
	sort: DataGridSort | null,
): number =>
	sort === null ? -1 : columns.findIndex((column) => column.id === sort.column);

/**
 * What the counter is allowed to say. `truncated` means the row cap bit — not
 * that the result is that size — so a capped count never appears without its
 * `+`, and there is no branch here that can print one.
 */
export const rowCountLabel = (statement: StatementResult): string => {
	if (statement.truncated) return `${COUNT.format(statement.rowCount)}+ rows`;
	if (statement.rowCount === 0) return "No rows";
	if (statement.rowCount === 1) return "1 row";
	return `${COUNT.format(statement.rowCount)} rows`;
};

/**
 * The sentence beside a capped result. The second half exists because a
 * sorted capped page looks exactly like a top-N and is not one: the client
 * only has the rows the cap let through.
 */
export const truncationNotice = (
	statement: StatementResult,
	sorted: boolean,
): string | null => {
	if (!statement.truncated) return null;
	const rows = COUNT.format(statement.rowCount);
	const capped = `Showing the first ${rows} rows — the console stops there. There are more rows than these; this is a cap, not the size of the result.`;
	if (!sorted) return capped;
	return `${capped} Sorting reorders only these ${rows} rows, not the whole result.`;
};

/** One readable line of a statement, for a tab's tooltip. */
export const statementSummary = (sql: string): string => {
	const collapsed = sql.trim().split("\n", 1).join("").replace(/\s+/g, " ");
	return collapsed.length > SUMMARY_LIMIT
		? `${collapsed.slice(0, SUMMARY_LIMIT - 1)}…`
		: collapsed;
};
```

- [x] **Step 4: Run the tests**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests/console-results-view.test.ts`
Expected: 16 passed.

- [x] **Step 5: Build the panel**

Create `packages/studio/ui/src/routes/database/console/results.tsx`:

```tsx
/**
 * The console's answer surface: which statement you are looking at, what it
 * returned, how long it took, and — while the run is going — the button that
 * stops it.
 *
 * Every rule is in `results-view.ts`. What is left here is wiring plus the
 * two states a grid cannot express: a statement with no result set, and a run
 * that has not answered yet.
 */
import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import { Skeleton } from "@senly/ui/skeleton";
import { CircleStop } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { ReactElement } from "react";

import type {
	QueryResult,
	StatementResult,
} from "../../../../src/lanes/database/contract";
import { DataGrid } from "../../components/data-grid";
import type { DataGridColumn, DataGridSort } from "../../components/data-grid";
import type { DatabaseLaneError } from "../../lib/database-client";
import { DatabaseErrorPanel } from "../errors";
import {
	consoleGridColumns,
	rowCountLabel,
	sortColumnIndex,
	sortRows,
	statementSummary,
	truncationNotice,
} from "./results-view";

import "./console.css";

/** Rows a skeleton stands in for, matching the explorer's page placeholder. */
const SKELETON_ROWS = 12;

const CancelButton = ({ onCancel }: { onCancel: () => void }): ReactElement => (
	<Button
		variant="outline"
		size="xs"
		className="db-console__cancel"
		title="Stop this run on the connector"
		onClick={onCancel}
	>
		<CircleStop size={12} aria-hidden="true" />
		Cancel
	</Button>
);

/**
 * One tab per statement, and only when there is more than one: a selector
 * over a set of one is chrome the common case should not pay for.
 */
const StatementStrip = ({
	statements,
	selected,
	onSelect,
}: {
	statements: StatementResult[];
	selected: number;
	onSelect: (index: number) => void;
}): ReactElement => (
	<nav className="db-tabs db-console__statements" aria-label="Statements">
		{statements.map((statement, index) => (
			<Button
				key={statement.index}
				variant="ghost"
				size="xs"
				className="db-tabs__tab"
				data-active={index === selected}
				title={`${statementSummary(statement.sql)} — ${rowCountLabel(statement)}, ${Math.round(statement.tookMs)}ms`}
				onClick={() => onSelect(index)}
			>
				{index + 1}
				<span className="db-console__tab-count">
					{statement.kind === "empty" ? "—" : rowCountLabel(statement)}
				</span>
			</Button>
		))}
	</nav>
);

/**
 * The telemetry row the spec calls the results bar. The display idiom is the
 * explorer toolbar's, classes included: 12px tabular monospace in the muted
 * foreground (database.css:385-398).
 */
const ResultsBar = ({
	statement,
	totalMs,
	statementCount,
	running,
	onCancel,
}: {
	statement: StatementResult;
	totalMs: number;
	statementCount: number;
	running: boolean;
	onCancel: () => void;
}): ReactElement => (
	<div className="db-toolbar db-console__bar">
		<span className="db-toolbar__range">{rowCountLabel(statement)}</span>
		{statement.truncated ? (
			<Badge variant="outline" className="db-console__cap">
				capped at {statement.rowCount}
			</Badge>
		) : null}

		<div className="db-toolbar__spacer" />

		{running ? <CancelButton onCancel={onCancel} /> : null}

		<span
			className="db-toolbar__took"
			title="Time this statement spent in the lane"
		>
			{Math.round(statement.tookMs)}ms
		</span>
		{/* One statement's total restates its own time; only a multi-statement
		    run has a second number worth printing. */}
		{statementCount > 1 ? (
			<span
				className="db-toolbar__took"
				title="Time the whole run spent in the lane"
			>
				{Math.round(totalMs)}ms total
			</span>
		) : null}
	</div>
);

const StatementPanel = ({
	statement,
	columns,
	rows,
	sort,
	onSortChange,
	running,
}: {
	statement: StatementResult;
	columns: DataGridColumn[];
	rows: StatementResult["rows"];
	sort: DataGridSort | null;
	onSortChange: (next: DataGridSort | null) => void;
	running: boolean;
}): ReactElement => {
	// An empty grid would claim the statement returned a shape with nothing
	// in it. "No result set" is a different fact, and this is it. A `rows`
	// statement with no rows still renders the grid: its columns are real.
	if (statement.kind === "empty" || statement.columns.length === 0) {
		return (
			<div className="db-console__empty" role="status">
				<p className="db-console__empty-title">No result set</p>
				<p className="db-console__empty-body">
					This statement returned no columns, so there is nothing to show. It
					ran in {Math.round(statement.tookMs)}ms.
				</p>
			</div>
		);
	}

	const notice = truncationNotice(statement, sort !== null);

	return (
		<>
			{notice === null ? null : (
				<p className="db-console__truncated" role="status">
					{notice}
				</p>
			)}
			<DataGrid
				columns={columns}
				rows={rows}
				rowOffset={0}
				sort={sort}
				onSortChange={onSortChange}
				isFetching={running}
				emptyMessage="This statement returned no rows."
			/>
		</>
	);
};

export type QueryResultsProps = {
	result: QueryResult | null;
	error: DatabaseLaneError | null;
	running: boolean;
	onCancel: () => void;
};

export const QueryResults = ({
	result,
	error,
	running,
	onCancel,
}: QueryResultsProps): ReactElement => {
	const [selected, setSelected] = useState(0);
	const [sort, setSort] = useState<DataGridSort | null>(null);

	const statements = result === null ? [] : result.statements;
	// A run can come back shorter than the last one; clamping at render keeps
	// the strip inside the data without a state round-trip, the way the grid
	// clamps its active cell (data-grid.tsx:258-261).
	const index =
		statements.length === 0 ? -1 : Math.min(selected, statements.length - 1);
	const statement = index < 0 ? null : (statements[index] ?? null);

	// A new run is a new set of statements, and a new statement is a new set
	// of columns: a sort naming a column this result does not have would
	// silently do nothing.
	useEffect(() => {
		setSelected(0);
		setSort(null);
	}, [result]);
	useEffect(() => {
		setSort(null);
	}, [index]);

	const columns = useMemo(
		() => consoleGridColumns(statement === null ? [] : statement.columns),
		[statement],
	);
	const rows = useMemo(() => {
		const source = statement === null ? [] : statement.rows;
		const at = sortColumnIndex(columns, sort);
		if (sort === null || at < 0) return source;
		return sortRows(source, at, sort.direction);
	}, [statement, columns, sort]);

	if (error !== null) {
		return (
			<div className="db-console__results">
				<DatabaseErrorPanel error={error} />
			</div>
		);
	}

	if (statement === null) {
		return (
			<div className="db-console__results">
				{running ? (
					<>
						<div className="db-toolbar db-console__bar">
							<div className="db-toolbar__spacer" />
							<CancelButton onCancel={onCancel} />
						</div>
						<div className="db-console__skeleton" aria-busy="true">
							{Array.from({ length: SKELETON_ROWS }, (_unused, row) => (
								<Skeleton key={row} className="db-console__skeleton-row" />
							))}
						</div>
					</>
				) : (
					<p className="db-console__idle">
						{result === null
							? "Nothing has run yet. Results appear here."
							: "That run produced no statements."}
					</p>
				)}
			</div>
		);
	}

	return (
		<div className="db-console__results">
			{statements.length > 1 ? (
				<StatementStrip
					statements={statements}
					selected={index}
					onSelect={setSelected}
				/>
			) : null}
			<ResultsBar
				statement={statement}
				totalMs={result === null ? 0 : result.totalMs}
				statementCount={statements.length}
				running={running}
				onCancel={onCancel}
			/>
			<StatementPanel
				statement={statement}
				columns={columns}
				rows={rows}
				sort={sort}
				onSortChange={setSort}
				running={running}
			/>
		</div>
	);
};
```

- [x] **Step 6: Style it**

Append to `packages/studio/ui/src/routes/database/console/console.css`, under
the `/* Tasks 7-9 append below */` marker Task 6 left. Geometry matches the
explorer: 32px rows, 12px/16px type, every colour through a `--senly-*` token
with its light default as a fallback.

```css
/* --- results panel (Task 7) ---------------------------------------------- */

.db-console__results {
	display: flex;
	flex-direction: column;
	flex: 1 1 auto;
	min-height: 0;
}

.db-console__statements {
	flex: none;
	gap: 2px;
	height: 32px;
	padding: 0 8px;
	border-bottom: 1px solid var(--senly-color-border, rgb(19 19 22 / 8%));
}

.db-console__tab-count {
	margin-left: 6px;
	font-variant-numeric: tabular-nums;
	color: var(--senly-color-muted-foreground, #5f5f6f);
}

.db-console__bar {
	flex: none;
	height: 32px;
}

.db-console__cap {
	flex: none;
	margin-left: 6px;
	font-size: 12px;
	line-height: 16px;
}

.db-console__cancel {
	flex: none;
	gap: 4px;
	height: 24px;
	padding: 0 8px;
}

/* The cap notice is part of the table's chrome, not a toast: it has to be
   readable at the same moment as the rows it qualifies. */
.db-console__truncated {
	flex: none;
	margin: 0;
	padding: 6px 10px;
	border-bottom: 1px solid var(--senly-color-border, rgb(19 19 22 / 8%));
	background: var(--senly-color-muted, #f0f0f2);
	font-size: 12px;
	line-height: 16px;
	color: var(--senly-color-muted-foreground, #5f5f6f);
}

.db-console__empty,
.db-console__idle {
	display: flex;
	flex-direction: column;
	gap: 4px;
	flex: 1 1 auto;
	align-items: center;
	justify-content: center;
	margin: 0;
	padding: 24px;
	text-align: center;
	font-size: 12px;
	line-height: 16px;
	color: var(--senly-color-muted-foreground, #5f5f6f);
}

.db-console__empty-title {
	margin: 0;
	font-size: var(--senly-text-base, 0.8125rem);
	color: var(--senly-color-foreground, #131316);
}

.db-console__empty-body {
	max-width: 44ch;
	margin: 0;
}

.db-console__skeleton {
	display: flex;
	flex-direction: column;
	gap: 4px;
	flex: 1 1 auto;
	padding: 8px;
}

.db-console__skeleton-row {
	flex: none;
	height: 24px;
}
```

- [x] **Step 7: Commit**

```bash
git add packages/studio/ui/src/routes/database/console/results-view.ts packages/studio/ui/src/routes/database/console/results.tsx packages/studio/ui/src/routes/database/console/console.css packages/studio/ui/tests/console-results-view.test.ts
git commit -m "feat(studio): show a console run's statements, rows and telemetry"
```

---

### Task 8: EXPLAIN ANALYZE as a tree

**Files:**

- Create: `packages/studio/ui/src/routes/database/console/explain-view.ts` — the arithmetic
- Create: `packages/studio/ui/src/routes/database/console/explain-tree.tsx` — the tree
- Modify: `packages/studio/ui/src/routes/database/console/results.tsx` — created by Task 7; anchor on the `StatementPanel` component and on its import block. No line numbers: the file is new in this plan.
- Modify: `packages/studio/ui/src/routes/database/console/console.css` — append after Task 7's block
- Test: `packages/studio/ui/tests/console-explain-view.test.ts`

**Interfaces:**

- Consumes: `ExplainNode`, `explainNodeSchema`, `StatementResult` from
  `packages/studio/src/lanes/database/contract.ts` (Task 1); `StatementPanel`
  in `console/results.tsx` (Task 7).
- Produces, from `explain-view.ts`:
  - `MISESTIMATE_FACTOR = 10`, `AUTO_COLLAPSE_ROWS = 40`, `AUTO_COLLAPSE_SHARE = 0.01`
  - `type ExplainMisestimate = "none" | "over" | "under"`
  - `type ExplainRow = { path: string; depth: number; label: string; detail: string[]; costTotal: number | null; rowsPlanned: number | null; rowsActual: number | null; actualMs: number | null; selfMs: number | null; selfShare: number; subtreeShare: number; misestimate: ExplainMisestimate; misestimateFactor: number | null; childCount: number; hiddenCount: number; collapsed: boolean; slowest: boolean }`
  - `type ExplainView = { rows: ExplainRow[]; totalMs: number | null; slowestPath: string | null; hiddenCount: number }`
  - `type CollapseLimits = { maxRows: number; minShare: number }`
  - `type TreeIntent = { kind: "move" | "expand" | "collapse"; path: string }`
  - `explainNodes(statement: StatementResult): ExplainNode[] | null`
  - `planTotalMs(nodes: ExplainNode[]): number | null`
  - `slowestPath(nodes: ExplainNode[]): string | null`
  - `misestimateOf(node: ExplainNode): { verdict: ExplainMisestimate; factor: number | null }`
  - `defaultCollapsedPaths(nodes: ExplainNode[], limits?: CollapseLimits): Record<string, true>`
  - `collapsiblePaths(nodes: ExplainNode[]): Record<string, true>`
  - `explainView(nodes: ExplainNode[], collapsed: Record<string, true>): ExplainView`
  - `treeKeyIntent(rows: ExplainRow[], path: string, key: string): TreeIntent | null`
  - `formatMs(ms: number | null): string`, `formatPlanRows(rows: number | null): string`,
    `formatCost(cost: number | null): string`, `misestimateLabel(row: ExplainRow): string | null`
- Produces, from `explain-tree.tsx`: `ExplainTree(props: { nodes: ExplainNode[] }): ReactElement`.

**What the tree shows, and how the expensive node is found**

Per node, one 24px row: the label, `planned → actual` rows, self time with its
share of the run, and total cost. Four signals, in this order of weight:

1. **Self time, not inclusive time.** A plan's root always has the largest
   inclusive time — it contains everything — so ranking by it says "the query
   is the slowest part of the query". Self time is `actualMs` minus the
   children's `actualMs`, clamped at zero because postgres rounds each node to
   three decimals and a parent can land a few microseconds under its
   children's sum. That is the number that answers "where did the time go".
2. **A relative bar.** Each row's time cell carries a background fill whose
   width is `selfShare`. It is a background, never the only carrier of the
   value: the milliseconds and the integer percentage are always printed as
   text beside it, which is why the bar is exempt from the 4.5:1 rule (that
   rule governs text, and the code-colour plan applies it to token colours the
   reader has to _read_). The fill is
   `color-mix(in srgb, var(--senly-color-brand, #ff6a1a) 22%, transparent)`.
3. **One `slowest` chip.** The single highest-self-time node gets
   `data-worst="true"`, a 2px left rule in `--senly-color-brand` and an outline
   badge reading `slowest`. Ties go to the first node in plan order. The badge
   text is `--senly-color-muted-foreground`, measured at **6.26:1** on the
   light card (`#5f5f6f` on `#ffffff`) and **7.03:1** on the dark card
   (`#a3a3ad` on `#1b1b1f`).
4. **Nothing is reordered.** Plan order _is_ the plan; sorting rows by cost
   would destroy the parent/child relationships the reader is reading.

The one colour that carries meaning is the misestimate chip, and it reuses the
existing `--senly-color-destructive` rather than adding a token: `#d92d20` on
the light card is **4.83:1**, `#f04438` on the dark card `#1b1b1f` is
**4.63:1** (`packages/ui/src/styles/tokens.css:55, :126`). Both clear 4.5:1, so
no new palette entry and no new contrast pass is needed. The tree renders on
`--senly-color-card`; on the light _background_ (`#f7f7f8`) the same red is
4.51:1, which still clears, so a themed surface swap does not break it.

**Planned versus actual, which is the point of reading a plan**

A node whose actual row count is an order of magnitude off its estimate is the
single most useful thing in an `EXPLAIN ANALYZE`, so it is the one thing the
tree says in words rather than in a number: `15× more rows than planned`, or
`1,200× fewer rows than planned`, in the destructive colour with a
`TriangleAlert`, and a `title` naming both counts exactly. The threshold is
`MISESTIMATE_FACTOR = 10` — an order of magnitude, as the brief asks.

Two guards on the arithmetic, both from how postgres reports:

- `rowsPlanned <= 0` is a node **without** an estimate, not a hundred-fold
  error: postgres never plans fewer than one row, so a zero means the field
  was absent. It reads `none`.
- `rowsActual` and `rowsPlanned` are both **per-loop**, exactly as pg reports
  them, so their ratio is the estimate error and nothing else. `actualMs`, by
  contrast, has already been multiplied by `Actual Loops` on the server. Mixing
  those two conventions is the easiest way to get this wrong, which is why the
  nested-loop fixture in Step 1 exists: its 13-loop `Bitmap Index Scan` is the
  slowest node in the plan at 0.221ms, and looks like a 0.017ms rounding error
  if the loops are dropped.

**A 60-node plan**

Auto-collapse by cost, never by depth, and never the branch holding the
slowest node:

- A plan of `AUTO_COLLAPSE_ROWS` (40) nodes or fewer opens whole. Nothing is
  hidden from a plan that already fits.
- Past that, any node **with children** whose whole subtree accounts for less
  than `AUTO_COLLAPSE_SHARE` (1%) of the run collapses. Its own row stays, with
  a `+59 nodes · 0.6%` chip, so the reader sees that something is folded and
  what it cost. A partitioned scan over 60 partitions is exactly this shape and
  becomes three rows.
- **No depth limit.** Depth is where the expensive leaf lives — in the fixture
  below the slowest node is four levels down — so a depth cut hides precisely
  what the reader came for.
- If 1% is not enough to get under 40 rows, nothing further is hidden and the
  container scrolls. Scrolling past cheap nodes is better than hiding a node
  that cost real time.
- An `Expand all` / `Collapse all` pair and a `59 cheap nodes folded` count sit
  in the tree's header, so the fold is always reversible and never silent.

Keyboard: the container is the focus holder with `aria-activedescendant`
naming the active row, the same pattern the grid uses for its active cell
(`data-grid.tsx:395-398`). Arrows walk and fold, Home/End jump. That decision
table is `treeKeyIntent`, a pure function, so it is unit-tested rather than
clicked at.

**When the plan does not validate**

`explainNodes` returns `null` and `StatementPanel` falls through to the grid,
which renders the single `plan` cell through `CellValueView`'s
`StructuredCell` — the json, honestly, with its own copy button — under a
one-line notice saying the plan did not match the shape this Studio
understands. No invented tree, and no lost output.

---

- [x] **Step 1: Write the failing test**

Create `packages/studio/ui/tests/console-explain-view.test.ts`. The two
fixtures are derived from real `EXPLAIN (ANALYZE, FORMAT JSON)` output
captured from `postgres:16-alpine` against a seeded 40,000-row `orders` /
5,000-row `customers` pair. The first one's raw plan, verbatim from psql:

```json
[
	{
		"Plan": {
			"Node Type": "Aggregate",
			"Strategy": "Sorted",
			"Startup Cost": 120.33,
			"Total Cost": 1025.95,
			"Plan Rows": 1,
			"Plan Width": 43,
			"Actual Startup Time": 17.8,
			"Actual Total Time": 17.804,
			"Actual Rows": 1,
			"Actual Loops": 1,
			"Plans": [
				{
					"Node Type": "Hash Join",
					"Parent Relationship": "Outer",
					"Join Type": "Inner",
					"Startup Cost": 120.33,
					"Total Cost": 967.49,
					"Plan Rows": 11689,
					"Plan Width": 11,
					"Actual Startup Time": 1.625,
					"Actual Total Time": 16.349,
					"Actual Rows": 11676,
					"Actual Loops": 1,
					"Inner Unique": true,
					"Hash Cond": "(o.customer_id = c.id)",
					"Plans": [
						{
							"Node Type": "Seq Scan",
							"Parent Relationship": "Outer",
							"Relation Name": "orders",
							"Alias": "o",
							"Startup Cost": 0.0,
							"Total Cost": 755.0,
							"Plan Rows": 35080,
							"Plan Width": 12,
							"Actual Startup Time": 0.101,
							"Actual Total Time": 7.213,
							"Actual Rows": 35038,
							"Actual Loops": 1,
							"Filter": "(total_cents > 100000)",
							"Rows Removed by Filter": 4962
						},
						{
							"Node Type": "Hash",
							"Parent Relationship": "Inner",
							"Startup Cost": 99.5,
							"Total Cost": 99.5,
							"Plan Rows": 1666,
							"Plan Width": 7,
							"Actual Startup Time": 1.487,
							"Actual Total Time": 1.489,
							"Actual Rows": 1666,
							"Actual Loops": 1,
							"Hash Buckets": 2048,
							"Hash Batches": 1,
							"Peak Memory Usage": 82,
							"Plans": [
								{
									"Node Type": "Seq Scan",
									"Parent Relationship": "Outer",
									"Relation Name": "customers",
									"Alias": "c",
									"Startup Cost": 0.0,
									"Total Cost": 99.5,
									"Plan Rows": 1666,
									"Plan Width": 7,
									"Actual Startup Time": 0.018,
									"Actual Total Time": 1.262,
									"Actual Rows": 1666,
									"Actual Loops": 1,
									"Filter": "(region = 'KE'::text)",
									"Rows Removed by Filter": 3334
								}
							]
						}
					]
				}
			]
		},
		"Planning Time": 3.425,
		"Triggers": [],
		"Execution Time": 18.725
	}
]
```

The second is the same database with a `Nested Loop` whose inner side runs 13
times, captured the same way — `"Actual Loops": 13` on the `Bitmap Heap Scan`
and the `Bitmap Index Scan` under it, `"Plan Rows": 1` against
`"Actual Rows": 15` at the root. Both are written below as the `ExplainNode[]`
the connector's `parseExplainJson` produces from them: `actualMs` is
`Actual Total Time × Actual Loops`, `rowsPlanned` / `rowsActual` stay
per-loop, `Loops: 13` lands in `detail`, and `Planning Time` / `Execution Time`
are root-only detail lines.

```ts
import { describe, expect, it } from "vitest";

import type {
	CellValue,
	ExplainNode,
	StatementResult,
} from "../../src/lanes/database/contract";
import {
	collapsiblePaths,
	defaultCollapsedPaths,
	explainNodes,
	explainView,
	formatCost,
	formatMs,
	formatPlanRows,
	misestimateLabel,
	misestimateOf,
	planTotalMs,
	slowestPath,
	treeKeyIntent,
} from "../src/routes/database/console/explain-view";

/**
 * `explain (analyze, format json) select c.region, count(*), sum(o.total_cents)
 *  from orders o join customers c on c.id = o.customer_id
 *  where c.region = 'KE' and o.total_cents > 100000 group by c.region`
 * on postgres 16, as the connector's parser hands it over.
 */
const HASH_JOIN: ExplainNode[] = [
	{
		label: "Aggregate",
		costTotal: 1025.95,
		rowsPlanned: 1,
		rowsActual: 1,
		actualMs: 17.804,
		detail: [
			"Strategy: Sorted",
			"Planning Time: 3.425 ms",
			"Execution Time: 18.725 ms",
		],
		children: [
			{
				label: "Hash Join",
				costTotal: 967.49,
				rowsPlanned: 11689,
				rowsActual: 11676,
				actualMs: 16.349,
				detail: ["Hash Cond: (o.customer_id = c.id)"],
				children: [
					{
						label: "Seq Scan on orders",
						costTotal: 755,
						rowsPlanned: 35080,
						rowsActual: 35038,
						actualMs: 7.213,
						detail: [
							"Filter: (total_cents > 100000)",
							"Rows Removed by Filter: 4962",
						],
						children: [],
					},
					{
						label: "Hash",
						costTotal: 99.5,
						rowsPlanned: 1666,
						rowsActual: 1666,
						actualMs: 1.489,
						detail: ["Peak Memory Usage: 82 kB"],
						children: [
							{
								label: "Seq Scan on customers",
								costTotal: 99.5,
								rowsPlanned: 1666,
								rowsActual: 1666,
								actualMs: 1.262,
								detail: [
									"Filter: (region = 'KE'::text)",
									"Rows Removed by Filter: 3334",
								],
								children: [],
							},
						],
					},
				],
			},
		],
	},
];

/**
 * The same database, joined the other way round so the inner side runs 13
 * times. `actualMs` here is already `Actual Total Time × Actual Loops`, which
 * is what makes the bitmap index scan the real cost of this plan.
 */
const NESTED_LOOP: ExplainNode[] = [
	{
		label: "Nested Loop",
		costTotal: 382.33,
		rowsPlanned: 1,
		rowsActual: 15,
		actualMs: 0.555,
		detail: [
			"Join Type: Inner",
			"Planning Time: 2.630 ms",
			"Execution Time: 0.725 ms",
		],
		children: [
			{
				label: "Index Scan using customers_pkey on customers",
				costTotal: 9.06,
				rowsPlanned: 13,
				rowsActual: 13,
				actualMs: 0.035,
				detail: [
					"Index Cond: (id < 40)",
					"Filter: (region = 'KE'::text)",
					"Rows Removed by Filter: 26",
				],
				children: [],
			},
			{
				label: "Bitmap Heap Scan on orders",
				costTotal: 28.7,
				rowsPlanned: 1,
				rowsActual: 1,
				actualMs: 0.429,
				detail: [
					"Loops: 13",
					"Recheck Cond: (c.id = customer_id)",
					"Filter: ((total_cents % '7'::bigint) = 3)",
					"Rows Removed by Filter: 7",
				],
				children: [
					{
						label: "Bitmap Index Scan using orders_customer_id_idx",
						costTotal: 4.04,
						rowsPlanned: 8,
						rowsActual: 8,
						actualMs: 0.221,
						detail: ["Loops: 13", "Index Cond: (customer_id = c.id)"],
						children: [],
					},
				],
			},
		],
	},
];

/** A partitioned scan: 62 nodes, 59 of which cost nothing between them. */
const PARTITIONED: ExplainNode[] = [
	{
		label: "Append",
		costTotal: 900,
		rowsPlanned: 590,
		rowsActual: 590,
		actualMs: 50,
		detail: [],
		children: [
			{
				label: "Seq Scan on events_hot",
				costTotal: 700,
				rowsPlanned: 100,
				rowsActual: 100,
				actualMs: 45,
				detail: [],
				children: [],
			},
			{
				label: "Append on events_cold",
				costTotal: 200,
				rowsPlanned: 490,
				rowsActual: 490,
				actualMs: 0.3,
				detail: [],
				children: Array.from({ length: 59 }, (_unused, index): ExplainNode => ({
					label: `Index Scan on events_p${index}`,
					costTotal: 4.2,
					rowsPlanned: 10,
					rowsActual: 10,
					actualMs: 0.005,
					detail: [],
					children: [],
				})),
			},
		],
	},
];

const rowAt = (nodes: ExplainNode[], path: string) => {
	const row = explainView(nodes, {}).rows.find(
		(candidate) => candidate.path === path,
	);
	if (row === undefined) throw new Error(`no row at ${path}`);
	return row;
};

describe("planTotalMs", () => {
	it("takes the run's total from the root's inclusive time", () => {
		expect(planTotalMs(HASH_JOIN)).toBeCloseTo(17.804, 3);
	});

	it("has no total for a plan that was never analyzed", () => {
		expect(
			planTotalMs([
				{
					label: "Seq Scan on orders",
					costTotal: 755,
					rowsPlanned: 35080,
					rowsActual: null,
					actualMs: null,
					detail: [],
					children: [],
				},
			]),
		).toBeNull();
	});
});

describe("self time", () => {
	it("charges each node only the time its children did not spend", () => {
		// The root holds 17.804ms of inclusive time; 16.349 of it is the join's.
		expect(rowAt(HASH_JOIN, "0").selfMs).toBeCloseTo(1.455, 3);
		expect(rowAt(HASH_JOIN, "0.0").selfMs).toBeCloseTo(7.647, 3);
		expect(rowAt(HASH_JOIN, "0.0.0").selfMs).toBeCloseTo(7.213, 3);
		expect(rowAt(HASH_JOIN, "0.0.1").selfMs).toBeCloseTo(0.227, 3);
		expect(rowAt(HASH_JOIN, "0.0.1.0").selfMs).toBeCloseTo(1.262, 3);
	});

	it("adds up to the whole run, so the shares are a share of something", () => {
		const view = explainView(HASH_JOIN, {});
		let share = 0;
		for (const row of view.rows) share += row.selfShare;
		expect(share).toBeCloseTo(1, 6);
	});
});

describe("slowestPath", () => {
	it("names the join, not the root that contains it", () => {
		// Ranking by inclusive time would always answer "the root".
		expect(slowestPath(HASH_JOIN)).toBe("0.0");
		expect(rowAt(HASH_JOIN, "0.0").slowest).toBe(true);
		expect(rowAt(HASH_JOIN, "0").slowest).toBe(false);
	});

	it("counts a 13-loop inner scan by the time it really spent", () => {
		// Per loop the bitmap index scan takes 0.017ms and looks like noise;
		// thirteen loops make it 0.221ms and the most expensive node here.
		expect(slowestPath(NESTED_LOOP)).toBe("0.1.0");
		expect(rowAt(NESTED_LOOP, "0.1.0").selfMs).toBeCloseTo(0.221, 3);
		expect(rowAt(NESTED_LOOP, "0").selfMs).toBeCloseTo(0.091, 3);
	});
});

describe("misestimateOf", () => {
	it("flags an order-of-magnitude underestimate and says how far off", () => {
		const root = NESTED_LOOP[0];
		if (root === undefined) throw new Error("fixture");
		expect(misestimateOf(root)).toEqual({ verdict: "under", factor: 15 });
		expect(misestimateLabel(rowAt(NESTED_LOOP, "0"))).toBe(
			"15× more rows than planned",
		);
	});

	it("leaves an estimate that was close enough alone", () => {
		// 11,689 planned against 11,676 actual is the planner doing its job.
		expect(rowAt(HASH_JOIN, "0.0").misestimate).toBe("none");
		expect(misestimateLabel(rowAt(HASH_JOIN, "0.0"))).toBeNull();
	});

	it("reports an overestimate when almost nothing came back", () => {
		expect(
			misestimateOf({
				label: "Index Scan on orders",
				costTotal: 8.3,
				rowsPlanned: 1200,
				rowsActual: 0,
				actualMs: 0.2,
				detail: [],
				children: [],
			}),
		).toEqual({ verdict: "over", factor: 1200 });
	});

	it("treats a missing estimate as missing, not as an error", () => {
		// Postgres never plans fewer than one row, so a zero means the field
		// was absent.
		expect(
			misestimateOf({
				label: "Result",
				costTotal: null,
				rowsPlanned: 0,
				rowsActual: 900,
				actualMs: 0.1,
				detail: [],
				children: [],
			}),
		).toEqual({ verdict: "none", factor: null });
	});
});

describe("defaultCollapsedPaths", () => {
	it("opens a plan that already fits, whole", () => {
		expect(defaultCollapsedPaths(HASH_JOIN)).toEqual({});
	});

	it("folds the cheap half of a 62-node partitioned plan by cost, not depth", () => {
		const collapsed = defaultCollapsedPaths(PARTITIONED);
		expect(collapsed).toEqual({ "0.1": true });

		const view = explainView(PARTITIONED, collapsed);
		expect(view.rows.map((row) => row.path)).toEqual(["0", "0.0", "0.1"]);
		expect(view.hiddenCount).toBe(59);
		// The folded row still says what it is hiding and what it cost.
		expect(rowAt(PARTITIONED, "0.1").subtreeShare).toBeCloseTo(0.006, 4);
		const folded = view.rows[2];
		if (folded === undefined) throw new Error("row");
		expect(folded.hiddenCount).toBe(59);
		expect(folded.collapsed).toBe(true);
	});

	it("never folds the branch holding the slowest node", () => {
		// With a 95% threshold the bitmap heap scan (77% of the run) would
		// fold — but the slowest node is inside it, so it stays open and the
		// only foldable branch in this plan is left alone.
		expect(
			defaultCollapsedPaths(NESTED_LOOP, { maxRows: 2, minShare: 0.95 }),
		).toEqual({});
	});
});

describe("collapsiblePaths", () => {
	it("leaves the roots open, since collapsing one hides the whole plan", () => {
		expect(collapsiblePaths(HASH_JOIN)).toEqual({
			"0.0": true,
			"0.0.1": true,
		});
	});
});

describe("treeKeyIntent", () => {
	const rows = explainView(HASH_JOIN, {}).rows;

	it("walks the visible rows with the arrows and jumps with Home and End", () => {
		expect(treeKeyIntent(rows, "0.0", "ArrowDown")).toEqual({
			kind: "move",
			path: "0.0.0",
		});
		expect(treeKeyIntent(rows, "0.0", "ArrowUp")).toEqual({
			kind: "move",
			path: "0",
		});
		expect(treeKeyIntent(rows, "0.0", "End")).toEqual({
			kind: "move",
			path: "0.0.1.0",
		});
		expect(treeKeyIntent(rows, "0.0.1", "Home")).toEqual({
			kind: "move",
			path: "0",
		});
	});

	it("expands a folded node with ArrowRight and descends once it is open", () => {
		const folded = explainView(HASH_JOIN, { "0.0": true }).rows;
		expect(treeKeyIntent(folded, "0.0", "ArrowRight")).toEqual({
			kind: "expand",
			path: "0.0",
		});
		expect(treeKeyIntent(rows, "0.0", "ArrowRight")).toEqual({
			kind: "move",
			path: "0.0.0",
		});
	});

	it("collapses with ArrowLeft, then climbs to the parent", () => {
		expect(treeKeyIntent(rows, "0.0", "ArrowLeft")).toEqual({
			kind: "collapse",
			path: "0.0",
		});
		expect(treeKeyIntent(rows, "0.0.0", "ArrowLeft")).toEqual({
			kind: "move",
			path: "0.0",
		});
		// A folded root has nothing left to fold and no parent to climb to.
		const foldedRoot = explainView(HASH_JOIN, { "0": true }).rows;
		expect(treeKeyIntent(foldedRoot, "0", "ArrowLeft")).toBeNull();
	});

	it("stays put at the edges and ignores a key it does not own", () => {
		expect(treeKeyIntent(rows, "0", "ArrowUp")).toEqual({
			kind: "move",
			path: "0",
		});
		expect(treeKeyIntent(rows, "0", "a")).toBeNull();
		expect(treeKeyIntent(rows, "9.9", "ArrowDown")).toBeNull();
	});
});

describe("the display formatters", () => {
	it("keeps precision where postgres has it", () => {
		// A 0.017ms index probe is a real number; rounding prints it as 0.
		expect(formatMs(0.017)).toBe("0.017");
		expect(formatMs(7.647)).toBe("7.65");
		expect(formatMs(1025.4)).toBe("1025");
		expect(formatMs(null)).toBe("—");
	});

	it("says nothing rather than zero for a count or cost it does not have", () => {
		expect(formatPlanRows(35038)).toBe("35,038");
		expect(formatPlanRows(null)).toBe("—");
		expect(formatCost(1025.95)).toBe("1,025.95");
		expect(formatCost(null)).toBe("—");
	});
});

describe("explainNodes", () => {
	const explainStatement = (cell: CellValue): StatementResult => ({
		index: 0,
		sql: "explain (analyze, format json) select 1",
		kind: "explain",
		columns: ["plan"],
		rows: [[cell]],
		rowCount: 1,
		truncated: false,
		tookMs: 2,
	});

	it("reads the node array out of the statement's single cell", () => {
		// Through json first, because that is what the cell is: a value the
		// connector serialised and the client parsed, not a typed object.
		const cell: CellValue = JSON.parse(JSON.stringify(NESTED_LOOP));
		const parsed = explainNodes(explainStatement(cell));
		expect(parsed?.[0]?.label).toBe("Nested Loop");
		expect(parsed?.[0]?.children).toHaveLength(2);
	});

	it("refuses a payload that is not a plan instead of inventing a tree", () => {
		expect(
			explainNodes(explainStatement({ Plan: { NodeType: "Seq Scan" } })),
		).toBeNull();
		expect(explainNodes(explainStatement("Seq Scan on orders"))).toBeNull();
	});

	it("has no plan to offer for a statement that returned rows", () => {
		expect(
			explainNodes({
				index: 0,
				sql: "select 1",
				kind: "rows",
				columns: ["one"],
				rows: [[1]],
				rowCount: 1,
				truncated: false,
				tookMs: 1,
			}),
		).toBeNull();
	});
});
```

- [x] **Step 2: Run it and watch it fail**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests/console-explain-view.test.ts`
Expected: FAIL — `Failed to resolve import "../src/routes/database/console/explain-view"`.

- [x] **Step 3: Implement the arithmetic**

Create `packages/studio/ui/src/routes/database/console/explain-view.ts`:

```ts
/**
 * The plan tree's arithmetic, kept out of the component so it can be proven
 * without a DOM.
 *
 * Three numbers do the work. `actualMs` is inclusive wall time — the
 * connector already multiplied postgres' per-loop `Actual Total Time` by
 * `Actual Loops` — so a node's own cost is that minus its children's, and
 * that is what "expensive" means in a plan: ranking by inclusive time always
 * answers "the root". `rowsPlanned` and `rowsActual` stay per-loop exactly as
 * postgres reports them, so their ratio is the estimate error and nothing
 * else.
 */
import { explainNodeSchema } from "../../../../src/lanes/database/contract";
import type {
	ExplainNode,
	StatementResult,
} from "../../../../src/lanes/database/contract";

/** An order of magnitude: the divergence an EXPLAIN reader is hunting for. */
export const MISESTIMATE_FACTOR = 10;
/** A plan this size or smaller opens whole. */
export const AUTO_COLLAPSE_ROWS = 40;
/** Below this share of the run, a subtree is folded rather than scrolled. */
export const AUTO_COLLAPSE_SHARE = 0.01;

const MS = new Intl.NumberFormat();
const COST = new Intl.NumberFormat(undefined, {
	minimumFractionDigits: 2,
	maximumFractionDigits: 2,
});

const explainNodesSchema = explainNodeSchema.array();

export type ExplainMisestimate = "none" | "over" | "under";

export type ExplainRow = {
	/** Index path — `"0.1.0"` — stable across folds, and the React key. */
	path: string;
	depth: number;
	label: string;
	detail: string[];
	costTotal: number | null;
	rowsPlanned: number | null;
	rowsActual: number | null;
	/** Inclusive time, loops included. */
	actualMs: number | null;
	/** Inclusive time less the children's: this node's own cost. */
	selfMs: number | null;
	selfShare: number;
	subtreeShare: number;
	misestimate: ExplainMisestimate;
	misestimateFactor: number | null;
	childCount: number;
	/** Descendants this row is standing in for while folded. */
	hiddenCount: number;
	collapsed: boolean;
	slowest: boolean;
};

export type ExplainView = {
	rows: ExplainRow[];
	totalMs: number | null;
	slowestPath: string | null;
	hiddenCount: number;
};

export type CollapseLimits = { maxRows: number; minShare: number };

export type TreeIntent = {
	kind: "move" | "expand" | "collapse";
	path: string;
};

/**
 * The plan as it arrives: `kind: "explain"` carries one row of one cell, and
 * that cell is the node array the connector's `parseExplainJson` produced.
 * It is validated here rather than trusted, because this is where a wire
 * value becomes a domain value and because a connector from another release
 * could send something else. A payload that does not validate returns `null`
 * and the caller shows the statement as the json it is.
 */
export const explainNodes = (
	statement: StatementResult,
): ExplainNode[] | null => {
	if (statement.kind !== "explain") return null;
	const cell = statement.rows[0]?.[0];
	if (cell === undefined) return null;
	const parsed = explainNodesSchema.safeParse(cell);
	return parsed.success ? parsed.data : null;
};

const childMs = (node: ExplainNode): number => {
	let total = 0;
	for (const child of node.children) total += child.actualMs ?? 0;
	return total;
};

/**
 * Clamped at zero: postgres rounds every node's time to three decimals, so a
 * parent can land a few microseconds under the sum of its children without
 * anything being wrong.
 */
const selfMsOf = (node: ExplainNode): number | null =>
	node.actualMs === null ? null : Math.max(0, node.actualMs - childMs(node));

export const planTotalMs = (nodes: ExplainNode[]): number | null => {
	let total = 0;
	let measured = false;
	for (const node of nodes) {
		if (node.actualMs === null) continue;
		total += node.actualMs;
		measured = true;
	}
	return measured ? total : null;
};

type Visit = {
	node: ExplainNode;
	path: string;
	depth: number;
	descendants: number;
};

const walk = (
	nodes: ExplainNode[],
	prefix: string,
	depth: number,
	into: Visit[],
): number => {
	let count = 0;
	nodes.forEach((node, index) => {
		const path = prefix === "" ? String(index) : `${prefix}.${index}`;
		const visit: Visit = { node, path, depth, descendants: 0 };
		into.push(visit);
		visit.descendants = walk(node.children, path, depth + 1, into);
		count += 1 + visit.descendants;
	});
	return count;
};

/** Pre-order, which is plan order: the order the tree renders in. */
const visitPlan = (nodes: ExplainNode[]): Visit[] => {
	const visits: Visit[] = [];
	walk(nodes, "", 0, visits);
	return visits;
};

/** True when a strict ancestor of `path` is folded. */
const isHidden = (path: string, collapsed: Record<string, true>): boolean => {
	let cut = path.lastIndexOf(".");
	while (cut > 0) {
		if (collapsed[path.slice(0, cut)] === true) return true;
		cut = path.lastIndexOf(".", cut - 1);
	}
	return false;
};

/**
 * The node that spent the most time on itself. Ties go to the first in plan
 * order, which is the shallowest and leftmost — the one a reader scanning
 * downwards meets first.
 */
export const slowestPath = (nodes: ExplainNode[]): string | null => {
	let best: string | null = null;
	let bestMs = -1;
	for (const visit of visitPlan(nodes)) {
		const self = selfMsOf(visit.node);
		if (self === null || self <= bestMs) continue;
		bestMs = self;
		best = visit.path;
	}
	return best;
};

export const misestimateOf = (
	node: ExplainNode,
): { verdict: ExplainMisestimate; factor: number | null } => {
	const planned = node.rowsPlanned;
	const actual = node.rowsActual;
	// Postgres never plans fewer than one row, so a zero or absent estimate is
	// a node without an estimate rather than an infinite error.
	if (planned === null || actual === null || planned <= 0) {
		return { verdict: "none", factor: null };
	}
	if (actual >= planned * MISESTIMATE_FACTOR) {
		return { verdict: "under", factor: Math.round(actual / planned) };
	}
	if (actual * MISESTIMATE_FACTOR <= planned) {
		return {
			verdict: "over",
			factor: Math.round(planned / Math.max(actual, 1)),
		};
	}
	return { verdict: "none", factor: null };
};

/**
 * What a big plan opens as. Nothing is hidden from a plan that already fits;
 * past that, whole subtrees accounting for under 1% of the run fold — never a
 * depth cut, because depth is where the expensive leaf lives, and never the
 * branch holding the slowest node, so the one row the reader came for is
 * always on screen. If 1% is not enough to get under the cap the rest
 * scrolls: hiding a node that cost real time would be worse.
 */
export const defaultCollapsedPaths = (
	nodes: ExplainNode[],
	limits: CollapseLimits = {
		maxRows: AUTO_COLLAPSE_ROWS,
		minShare: AUTO_COLLAPSE_SHARE,
	},
): Record<string, true> => {
	const visits = visitPlan(nodes);
	if (visits.length <= limits.maxRows) return {};
	const total = planTotalMs(nodes);
	const slowest = slowestPath(nodes);
	const collapsed: Record<string, true> = {};
	for (const visit of visits) {
		if (visit.descendants === 0) continue;
		if (slowest !== null && slowest.startsWith(`${visit.path}.`)) continue;
		// An already-folded ancestor hides this one; a second entry would
		// linger when the reader expands that ancestor.
		if (isHidden(visit.path, collapsed)) continue;
		const share =
			total === null || total <= 0 ? 0 : (visit.node.actualMs ?? 0) / total;
		if (share < limits.minShare) collapsed[visit.path] = true;
	}
	return collapsed;
};

/** Every branch `Collapse all` folds: the roots stay open. */
export const collapsiblePaths = (
	nodes: ExplainNode[],
): Record<string, true> => {
	const collapsible: Record<string, true> = {};
	for (const visit of visitPlan(nodes)) {
		if (visit.depth > 0 && visit.node.children.length > 0) {
			collapsible[visit.path] = true;
		}
	}
	return collapsible;
};

export const explainView = (
	nodes: ExplainNode[],
	collapsed: Record<string, true>,
): ExplainView => {
	const total = planTotalMs(nodes);
	const divisor = total === null || total <= 0 ? 0 : total;
	const slowest = slowestPath(nodes);
	const rows: ExplainRow[] = [];
	let hidden = 0;

	for (const visit of visitPlan(nodes)) {
		if (isHidden(visit.path, collapsed)) {
			hidden += 1;
			continue;
		}
		const self = selfMsOf(visit.node);
		const folded = visit.descendants > 0 && collapsed[visit.path] === true;
		const misestimate = misestimateOf(visit.node);
		rows.push({
			path: visit.path,
			depth: visit.depth,
			label: visit.node.label,
			detail: visit.node.detail,
			costTotal: visit.node.costTotal,
			rowsPlanned: visit.node.rowsPlanned,
			rowsActual: visit.node.rowsActual,
			actualMs: visit.node.actualMs,
			selfMs: self,
			selfShare: divisor === 0 || self === null ? 0 : self / divisor,
			subtreeShare: divisor === 0 ? 0 : (visit.node.actualMs ?? 0) / divisor,
			misestimate: misestimate.verdict,
			misestimateFactor: misestimate.factor,
			childCount: visit.node.children.length,
			hiddenCount: folded ? visit.descendants : 0,
			collapsed: folded,
			slowest: visit.path === slowest,
		});
	}

	return {
		rows,
		totalMs: total,
		slowestPath: slowest,
		hiddenCount: hidden,
	};
};

/**
 * The tree's keyboard model as a function of the visible rows, so it is
 * proven here rather than clicked at. It mirrors the grid's own switch
 * (components/data-grid.tsx:352-383) and the standard tree bindings.
 */
export const treeKeyIntent = (
	rows: ExplainRow[],
	path: string,
	key: string,
): TreeIntent | null => {
	const at = rows.findIndex((row) => row.path === path);
	const row = rows[at];
	if (at < 0 || row === undefined) return null;

	const move = (index: number): TreeIntent | null => {
		const target = rows[Math.min(Math.max(index, 0), rows.length - 1)];
		return target === undefined ? null : { kind: "move", path: target.path };
	};

	switch (key) {
		case "ArrowDown":
			return move(at + 1);
		case "ArrowUp":
			return move(at - 1);
		case "Home":
			return move(0);
		case "End":
			return move(rows.length - 1);
		case "ArrowRight":
			if (row.childCount === 0) return null;
			return row.collapsed ? { kind: "expand", path: row.path } : move(at + 1);
		case "ArrowLeft": {
			if (row.childCount > 0 && !row.collapsed) {
				return { kind: "collapse", path: row.path };
			}
			const cut = row.path.lastIndexOf(".");
			if (cut <= 0) return null;
			const parent = row.path.slice(0, cut);
			const parentAt = rows.findIndex((candidate) => candidate.path === parent);
			return parentAt < 0 ? null : move(parentAt);
		}
		default:
			return null;
	}
};

/**
 * Precision follows magnitude: a fast index probe really does take 0.017ms,
 * and rounding would print a plan's cheapest half as `0`.
 */
export const formatMs = (ms: number | null): string => {
	if (ms === null) return "—";
	if (ms < 1) return ms.toFixed(3);
	if (ms < 100) return ms.toFixed(2);
	return String(Math.round(ms));
};

export const formatPlanRows = (rows: number | null): string =>
	rows === null ? "—" : MS.format(rows);

export const formatCost = (cost: number | null): string =>
	cost === null ? "—" : COST.format(cost);

/** The chip's sentence — the divergence, in words rather than in a ratio. */
export const misestimateLabel = (row: ExplainRow): string | null => {
	if (row.misestimate === "none" || row.misestimateFactor === null) return null;
	const factor = MS.format(row.misestimateFactor);
	return row.misestimate === "under"
		? `${factor}× more rows than planned`
		: `${factor}× fewer rows than planned`;
};
```

- [x] **Step 4: Run the tests**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests/console-explain-view.test.ts`
Expected: 23 passed.

- [x] **Step 5: Build the tree**

Create `packages/studio/ui/src/routes/database/console/explain-tree.tsx`:

```tsx
/**
 * EXPLAIN ANALYZE as a tree, which is the only shape the numbers mean
 * anything in: a node's cost is what its children did not spend.
 *
 * Three signals, in weight order — self time as text, self time as a bar, and
 * one `slowest` chip — plus the estimate error in words, because a node whose
 * actual row count is an order of magnitude off its plan is the single most
 * useful line in a plan. Nothing is reordered: plan order is the plan.
 *
 * Every number and every fold decision comes from `explain-view.ts`.
 */
import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import { ChevronDown, ChevronRight, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, ReactElement } from "react";

import type { ExplainNode } from "../../../../src/lanes/database/contract";
import {
	collapsiblePaths,
	defaultCollapsedPaths,
	explainView,
	formatCost,
	formatMs,
	formatPlanRows,
	misestimateLabel,
	treeKeyIntent,
} from "./explain-view";

import "./console.css";

/** Indent per level, in px: deep enough to read, tight enough for 12 levels. */
const INDENT = 14;

export const ExplainTree = ({
	nodes,
}: {
	nodes: ExplainNode[];
}): ReactElement => {
	const treeId = useId();
	const [collapsed, setCollapsed] = useState<Record<string, true>>(() =>
		defaultCollapsedPaths(nodes),
	);
	const [focused, setFocused] = useState<string | null>(null);

	// A new plan is a new set of paths; the old folds would name branches this
	// plan does not have.
	useEffect(() => {
		setCollapsed(defaultCollapsedPaths(nodes));
		setFocused(null);
	}, [nodes]);

	const view = useMemo(() => explainView(nodes, collapsed), [nodes, collapsed]);

	const expand = useCallback((path: string) => {
		setCollapsed((current) => {
			const next: Record<string, true> = {};
			for (const key of Object.keys(current)) {
				if (key !== path) next[key] = true;
			}
			return next;
		});
	}, []);

	const collapse = useCallback((path: string) => {
		setCollapsed((current) => ({ ...current, [path]: true }));
	}, []);

	// Clamped at render: a fold can remove the focused row, and re-deriving is
	// cheaper and more truthful than a state round-trip.
	const active =
		focused !== null && view.rows.some((row) => row.path === focused)
			? focused
			: (view.rows[0]?.path ?? null);

	const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
		if (active === null) return;
		const intent = treeKeyIntent(view.rows, active, event.key);
		if (intent === null) return;
		event.preventDefault();
		if (intent.kind === "move") setFocused(intent.path);
		else if (intent.kind === "expand") expand(intent.path);
		else collapse(intent.path);
	};

	return (
		<div className="db-explain">
			<div className="db-explain__head">
				<span className="db-explain__total">
					{formatMs(view.totalMs)}ms total
				</span>
				{view.hiddenCount === 0 ? null : (
					<span className="db-explain__folded-count">
						{view.hiddenCount} cheap nodes folded
					</span>
				)}
				<div className="db-toolbar__spacer" />
				<Button
					variant="ghost"
					size="xs"
					onClick={() => setCollapsed({})}
					disabled={view.hiddenCount === 0}
				>
					Expand all
				</Button>
				<Button
					variant="ghost"
					size="xs"
					onClick={() => setCollapsed(collapsiblePaths(nodes))}
				>
					Collapse all
				</Button>
			</div>

			<div className="db-explain__legend" aria-hidden="true">
				<span>Node</span>
				<span>rows planned → actual</span>
				<span>self time</span>
				<span>cost</span>
			</div>

			{/* Focus lives on the container and `aria-activedescendant` names
			    the row, the pattern the grid uses for its active cell. */}
			<div
				className="db-explain__rows"
				role="tree"
				aria-label="Query plan"
				tabIndex={0}
				aria-activedescendant={
					active === null ? undefined : `${treeId}-${active}`
				}
				onKeyDown={onKeyDown}
			>
				{view.rows.map((row) => {
					const misestimate = misestimateLabel(row);
					const share = Math.round(row.selfShare * 100);
					return (
						<div
							key={row.path}
							id={`${treeId}-${row.path}`}
							role="treeitem"
							aria-level={row.depth + 1}
							aria-expanded={row.childCount === 0 ? undefined : !row.collapsed}
							className="db-explain__row"
							data-active={row.path === active}
							data-worst={row.slowest}
							data-misestimate={row.misestimate}
							onClick={() => setFocused(row.path)}
						>
							<span
								className="db-explain__label"
								style={{ paddingLeft: `${row.depth * INDENT}px` }}
							>
								{row.childCount === 0 ? (
									<span className="db-explain__leaf" aria-hidden="true" />
								) : (
									<Button
										variant="ghost"
										size="icon-sm"
										className="db-explain__chevron"
										aria-label={
											row.collapsed
												? `Expand ${row.label}`
												: `Collapse ${row.label}`
										}
										onClick={(event) => {
											event.stopPropagation();
											if (row.collapsed) expand(row.path);
											else collapse(row.path);
										}}
									>
										{row.collapsed ? (
											<ChevronRight size={13} aria-hidden="true" />
										) : (
											<ChevronDown size={13} aria-hidden="true" />
										)}
									</Button>
								)}
								<span className="db-explain__name">{row.label}</span>
								{row.slowest ? (
									<Badge variant="outline" className="db-explain__slowest">
										slowest
									</Badge>
								) : null}
								{misestimate === null ? null : (
									<Badge
										variant="outline"
										className="db-explain__misestimate"
										title={`The planner expected ${formatPlanRows(row.rowsPlanned)} rows here; ${formatPlanRows(row.rowsActual)} came back.`}
									>
										<TriangleAlert size={11} aria-hidden="true" />
										{misestimate}
									</Badge>
								)}
								{row.hiddenCount === 0 ? null : (
									<span className="db-explain__folded">
										+{row.hiddenCount} nodes ·{" "}
										{(row.subtreeShare * 100).toFixed(1)}%
									</span>
								)}
							</span>

							<span className="db-explain__estimate">
								{formatPlanRows(row.rowsPlanned)} →{" "}
								{formatPlanRows(row.rowsActual)}
							</span>

							<span className="db-explain__time">
								{/* Background only: the number beside it is always the
								    carrier of the value, never this fill. */}
								<span
									className="db-explain__bar"
									aria-hidden="true"
									style={{ width: `${share}%` }}
								/>
								<span className="db-explain__ms">{formatMs(row.selfMs)}ms</span>
								<span className="db-explain__share">{share}%</span>
							</span>

							<span className="db-explain__cost">
								{formatCost(row.costTotal)}
							</span>

							{row.collapsed || row.detail.length === 0 ? null : (
								<span
									className="db-explain__detail"
									style={{ paddingLeft: `${row.depth * INDENT + 26}px` }}
								>
									{row.detail.map((line) => (
										<span key={line} className="db-explain__detail-line">
											{line}
										</span>
									))}
								</span>
							)}
						</div>
					);
				})}
			</div>
		</div>
	);
};
```

- [x] **Step 6: Give the results panel its plan branch**

Modify `packages/studio/ui/src/routes/database/console/results.tsx` — created
by Task 7. Two edits; anchor on the named constructs rather than on line
numbers, because the file is new in this plan.

First, extend the import block, keeping the existing imports:

```tsx
import { ExplainTree } from "./explain-tree";
import { explainNodes } from "./explain-view";
```

Then, inside `StatementPanel`, insert the plan branch immediately **after**
the `kind === "empty"` early return and **before** the `const notice = …`
line, so an explain statement never reaches the grid path:

```tsx
// `kind: "explain"` carries its node array in the statement's single
// cell. `explainNodes` validates it rather than trusting it; a payload it
// refuses falls through to the grid below, which renders the cell as the
// json it is through `StructuredCell` — honest output beats an invented
// tree.
const plan = explainNodes(statement);
if (plan !== null) return <ExplainTree nodes={plan} />;
const unreadablePlan = statement.kind === "explain";
```

and replace the notice paragraph in the returned markup with the two lines,
so the fallback says why it is showing json:

```tsx
{
	unreadablePlan ? (
		<p className="db-console__truncated" role="status">
			This ran as EXPLAIN, but its plan did not match the shape this Studio
			understands — showing the plan the connector sent instead.
		</p>
	) : null;
}
{
	notice === null ? null : (
		<p className="db-console__truncated" role="status">
			{notice}
		</p>
	);
}
```

- [x] **Step 7: Style the tree**

Append to `packages/studio/ui/src/routes/database/console/console.css`, after
Task 7's block:

```css
/* --- plan tree (Task 8) -------------------------------------------------- */

.db-explain {
	display: flex;
	flex-direction: column;
	flex: 1 1 auto;
	min-height: 0;
}

.db-explain__head {
	display: flex;
	align-items: center;
	gap: 8px;
	flex: none;
	height: 32px;
	padding: 0 8px;
	border-bottom: 1px solid var(--senly-color-border, rgb(19 19 22 / 8%));
}

.db-explain__total,
.db-explain__folded-count {
	font-family: var(--senly-font-mono, ui-monospace, monospace);
	font-size: 12px;
	line-height: 16px;
	letter-spacing: 0.6px;
	font-variant-numeric: tabular-nums;
	color: var(--senly-color-muted-foreground, #5f5f6f);
}

.db-explain__legend,
.db-explain__row {
	display: grid;
	grid-template-columns: minmax(0, 1fr) 168px 132px 88px;
	align-items: center;
	column-gap: 8px;
	padding: 0 8px;
}

.db-explain__legend {
	flex: none;
	height: 24px;
	border-bottom: 1px solid var(--senly-color-border, rgb(19 19 22 / 8%));
	font-size: 12px;
	line-height: 16px;
	color: var(--senly-color-muted-foreground, #5f5f6f);
}

.db-explain__rows {
	flex: 1 1 auto;
	min-height: 0;
	overflow: auto;
}

.db-explain__rows:focus-visible {
	outline: 2px solid var(--senly-color-ring, #ff5800);
	outline-offset: -2px;
}

.db-explain__row {
	min-height: 24px;
	border-bottom: 1px solid var(--senly-color-border, rgb(19 19 22 / 8%));
	font-size: 12px;
	line-height: 16px;
}

.db-explain__row[data-active="true"] {
	background: var(--senly-color-muted, #f0f0f2);
}

/* A 2px rule, not a text colour: the `slowest` badge beside it carries the
   meaning in words, and its text is the muted token (6.26:1 light,
   7.03:1 dark against the card). */
.db-explain__row[data-worst="true"] {
	box-shadow: inset 2px 0 0 var(--senly-color-brand, #ff6a1a);
}

.db-explain__label {
	display: flex;
	align-items: center;
	gap: 4px;
	min-width: 0;
}

.db-explain__leaf {
	flex: none;
	width: 22px;
}

.db-explain__chevron {
	flex: none;
	width: 22px;
	height: 22px;
}

.db-explain__name {
	overflow: hidden;
	white-space: nowrap;
	text-overflow: ellipsis;
	font-family: var(--senly-font-mono, ui-monospace, monospace);
	letter-spacing: 0.6px;
	color: var(--senly-color-foreground, #131316);
}

.db-explain__slowest,
.db-explain__folded {
	flex: none;
	font-size: 12px;
	line-height: 16px;
	color: var(--senly-color-muted-foreground, #5f5f6f);
}

/* The one colour that carries meaning. `--senly-color-destructive` is
   4.83:1 on the light card (#d92d20 on #ffffff) and 4.63:1 on the dark one
   (#f04438 on #1b1b1f), so no new token and no new contrast pass. */
.db-explain__misestimate {
	display: inline-flex;
	align-items: center;
	gap: 3px;
	flex: none;
	color: var(--senly-color-destructive, #d92d20);
	border-color: color-mix(
		in srgb,
		var(--senly-color-destructive, #d92d20) 32%,
		transparent
	);
}

.db-explain__estimate,
.db-explain__cost {
	font-family: var(--senly-font-mono, ui-monospace, monospace);
	font-variant-numeric: tabular-nums;
	text-align: right;
	color: var(--senly-color-muted-foreground, #5f5f6f);
}

.db-explain__time {
	position: relative;
	display: flex;
	align-items: center;
	justify-content: flex-end;
	gap: 6px;
	font-family: var(--senly-font-mono, ui-monospace, monospace);
	font-variant-numeric: tabular-nums;
}

.db-explain__bar {
	position: absolute;
	inset: 3px auto 3px 0;
	border-radius: 2px;
	background: color-mix(
		in srgb,
		var(--senly-color-brand, #ff6a1a) 22%,
		transparent
	);
}

.db-explain__ms {
	position: relative;
	color: var(--senly-color-foreground, #131316);
}

.db-explain__share {
	position: relative;
	width: 34px;
	text-align: right;
	color: var(--senly-color-muted-foreground, #5f5f6f);
}

.db-explain__detail {
	display: flex;
	flex-direction: column;
	grid-column: 1 / -1;
	padding-bottom: 4px;
	font-family: var(--senly-font-mono, ui-monospace, monospace);
	font-size: 12px;
	line-height: 16px;
	color: var(--senly-color-muted-foreground, #5f5f6f);
}
```

- [x] **Step 8: Run both suites**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests/console-explain-view.test.ts ui/tests/console-results-view.test.ts`
Expected: 39 passed (23 plan cases plus Task 7's 16).

- [x] **Step 9: Commit**

```bash
git add packages/studio/ui/src/routes/database/console/explain-view.ts packages/studio/ui/src/routes/database/console/explain-tree.tsx packages/studio/ui/src/routes/database/console/results.tsx packages/studio/ui/src/routes/database/console/console.css packages/studio/ui/tests/console-explain-view.test.ts
git commit -m "feat(studio): render EXPLAIN ANALYZE as a tree with self-time shares"
```

---

### Task 9: Export

**Files:**

- Create: `packages/studio/ui/src/routes/database/console/export.ts` — pure string production
- Create: `packages/studio/ui/src/routes/database/console/export-menu.tsx` — the affordance and the download
- Modify: `packages/studio/ui/src/routes/database/console/results.tsx` — created by Task 7; anchor on `ResultsBar` and on the `QueryResults` return
- Modify: `packages/studio/ui/src/routes/database/console/console.css` — append after Task 8's block
- Test: `packages/studio/ui/tests/console-export.test.ts`

**Interfaces:**

- Consumes: `CellValue` from the lane contract; `isCellBytes`,
  `isStructuredCell` from `packages/studio/ui/src/components/cell-text.ts:90-100`;
  `uniqueColumnNames` from `console/results-view.ts` (Task 7); `ResultsBar` in
  `console/results.tsx` (Task 7); `DropdownMenu`, `DropdownMenuContent`,
  `DropdownMenuItem`, `DropdownMenuLabel`, `DropdownMenuSeparator`,
  `DropdownMenuTrigger` from `@senly/ui/dropdown-menu`
  (`packages/ui/src/components/dropdown-menu.tsx:139-148`, base-ui, so the
  trigger takes `render={<Button … />}` and `DropdownMenu` takes
  `open`/`onOpenChange`); `useHotkey` from `@tanstack/react-hotkeys`.
- Produces, from `export.ts`:
  - `type ExportFormat = "csv" | "tsv" | "json"`
  - `type ExportSource = { columns: string[]; rows: CellValue[][] }`
  - `bytesToHexLiteral(base64: string): string`
  - `csvField(value: CellValue): string`, `tsvField(value: CellValue): string`
  - `toCsv(source: ExportSource): string`, `toTsv(…)`, `toJson(…)`
  - `serializeExport(source: ExportSource, format: ExportFormat): string`
  - `exportMimeType(format: ExportFormat): string`
  - `exportFilename(format: ExportFormat, at: Date): string`
- Produces, from `export-menu.tsx`:
  `ConsoleExportMenu(props: { source: ExportSource; truncated: boolean; disabled: boolean }): ReactElement`.

**Formats: CSV, TSV, JSON. Not INSERT — and why**

The spec asks for four (`:587`). Three ship. `INSERT` statements are **not
offered**, and the menu says so in a disabled row rather than hiding it,
because the absence is the answer to a real question:

- **There is no table name to write.** A console statement is arbitrary SQL.
  `select c.region, count(*) from orders o join customers c …` has no single
  source table; a `union` has two; `select now()` has none. data-peek can ship
  `exportToSQL` because its caller hands it `options.tableName` from a table
  page (`apps/desktop/src/renderer/src/lib/export.ts:55-61`). The console has
  no such caller.
- **The wire carries no per-column provenance either.** `StatementResult` is
  `columns: string[]`. Postgres' `RowDescription` does carry `tableID` and
  `columnID` per field, so the information exists at the driver — but getting
  it into the contract means a new field and a `pg_class`/`pg_attribute`
  lookup in the connector. That is server work, named here, not guessed at.
- **A guess is worse than nothing.** An `INSERT INTO customers …` built from a
  join's columns is valid SQL that writes the wrong rows into the wrong table.
  Exporting a file a reader might run is the one place a plausible guess does
  real damage.
- **And a join can make the statement impossible anyway.** Two columns named
  `id` cannot both appear in one `INSERT` column list.

Where it lands instead: the **explorer**, which has `TableMeta` — a real
schema, a real table name and real column types — and where an `INSERT` export
is unambiguous. That is a named follow-up, not this task. The disabled menu
row carries the one-sentence version so the reader is not left wondering.

**The conventions, stated because the formats cannot state them**

NULL and the empty string are different values and CSV has no way to say so
without a convention. Ours is postgres' own, so a `COPY` round-trip restores
both:

| value                               | CSV                 | TSV             | JSON                               |
| ----------------------------------- | ------------------- | --------------- | ---------------------------------- |
| `null`                              | _(empty, unquoted)_ | `\N`            | `null`                             |
| `""`                                | `""`                | _(empty)_       | `""`                               |
| `"has, comma"`                      | `"has, comma"`      | `has, comma`    | `"has, comma"`                     |
| `'say "hi"'`                        | `"say ""hi"""`      | `say "hi"`      | `"say \"hi\""`                     |
| `"a\nb"`                            | `"a` ⏎ `b"`         | `a\nb`          | `"a\nb"`                           |
| `{ $bytes: "SGVsbG8=", length: 5 }` | `\x48656c6c6f`      | `\\x48656c6c6f` | `{"$bytes":"SGVsbG8=","length":5}` |
| `{ a: "x,y" }`                      | `"{""a"":""x,y""}"` | `{"a":"x,y"}`   | `{ "a": "x,y" }`                   |
| `"2026-09-01 09:00:00+00"`          | verbatim            | verbatim        | verbatim                           |

- **CSV** is RFC 4180 and `COPY … WITH (FORMAT csv)`: a field is quoted when
  it contains `,`, `"`, CR or LF, **or is the empty string**; quotes double.
  So `a,,b` is a NULL and `a,"",b` is an empty string. Rows end CRLF, which is
  what RFC 4180 and Excel expect; a newline inside a value stays literal
  inside the quotes.
- **TSV** is `COPY … WITH (FORMAT text)`: NULL is `\N`, and `\\`, `\t`, `\n`,
  `\r` are escaped rather than quoted — so a field can never contain a raw
  delimiter and there is no quoting rule to get wrong. Backslash is escaped
  first, which is why a `bytea` literal reads `\\x48656c6c6f`.
- **JSON** is the lossless one: `null` stays null, `""` stays `""`, and a
  `bytea` cell keeps the `{ $bytes, length }` envelope the wire used rather
  than being flattened to hex. When the NULL/empty distinction matters, export
  JSON — and the menu's JSON row says exactly that in its `title`.
- **Timestamps are never reinterpreted.** `CellValueView` reformats a
  timestamp for display (`cell-value.tsx:145-154`); export does not. The
  console does not know the column's type, and rewriting a string the database
  produced would change the value in the file.
- **`bytea` in the flat formats is postgres' hex literal**, not base64:
  `\x48656c6c6f` is what psql prints and what pastes back into a query.

**Scope of a file:** the selected statement, every row the client has, in the
order the reader is looking at — a client sort included, since the grid is
what they are exporting. When the statement is `truncated` the menu label says
`Export 500 rows (capped)`, because the file is capped too.

**Purity:** `export.ts` produces strings and imports nothing but the contract
type, two value-shape helpers and `uniqueColumnNames`. The `Blob`, the
`URL.createObjectURL` and the anchor click live in the component.

**Attribution:** CSV quoting, the json row assembly, the download trigger and
the timestamped filename follow data-peek's exporter. Both files that were
read carry the attribution comment naming the source file and the copyright
line, as required.

---

- [x] **Step 1: Write the failing test**

Create `packages/studio/ui/tests/console-export.test.ts`:

```ts
import { describe, expect, it } from "vitest";

import type { CellValue } from "../../src/lanes/database/contract";
import {
	bytesToHexLiteral,
	exportFilename,
	toCsv,
	toJson,
	toTsv,
} from "../src/routes/database/console/export";
import type { ExportSource } from "../src/routes/database/console/export";

/** One row per hard case, so every assertion below names its own value. */
const SOURCE: ExportSource = {
	columns: ["id", "note", "payload", "blob", "created_at"],
	rows: [
		[1, "plain", null, null, "2026-09-01 09:00:00+00"],
		[
			2,
			"has, comma",
			{ a: "x,y", b: [1, null] },
			{ $bytes: "SGVsbG8=", length: 5 },
			"2026-09-01T09:00:00.000Z",
		],
		[3, 'say "hi"', null, null, "2026-09-01 09:00:01+00"],
		[4, "line\nbreak\ttab", null, null, "2026-09-01 09:00:02+00"],
		[5, "", true, null, "2026-09-01 09:00:03+00"],
	],
};

const csvLines = (source: ExportSource): string[] =>
	toCsv(source).split("\r\n");
const tsvLines = (source: ExportSource): string[] => toTsv(source).split("\n");

describe("toCsv", () => {
	it("quotes a value carrying the delimiter and doubles an embedded quote", () => {
		const lines = csvLines(SOURCE);
		expect(lines[0]).toBe("id,note,payload,blob,created_at");
		expect(lines[2]).toContain('"has, comma"');
		expect(lines[3]).toContain('"say ""hi"""');
	});

	it("keeps an embedded newline inside the quotes rather than breaking the row", () => {
		// A quoted field may span lines in RFC 4180, so the row below is two
		// physical lines and the reader's value survives intact.
		expect(toCsv(SOURCE)).toContain('"line\nbreak\ttab"');
	});

	it("writes NULL as an absent field and the empty string as a quoted one", () => {
		// The one distinction CSV cannot make without a convention. This is
		// postgres' own, so a COPY round-trip restores both.
		const lines = csvLines(SOURCE);
		expect(lines[1]).toBe("1,plain,,,2026-09-01 09:00:00+00");
		expect(lines[5]).toBe('5,"",true,,2026-09-01 09:00:03+00');
	});

	it("writes a bytea cell as the hex literal postgres itself prints", () => {
		expect(csvLines(SOURCE)[2]).toContain("\\x48656c6c6f");
	});

	it("writes nested json as one compact field", () => {
		expect(csvLines(SOURCE)[2]).toContain('"{""a"":""x,y"",""b"":[1,null]}"');
	});

	it("passes a timestamp through exactly as the database sent it", () => {
		// Display reformats timestamps; a file must not, since the console does
		// not know the column's type.
		expect(csvLines(SOURCE)[1]?.endsWith("2026-09-01 09:00:00+00")).toBe(true);
		expect(csvLines(SOURCE)[2]?.endsWith("2026-09-01T09:00:00.000Z")).toBe(
			true,
		);
	});

	it("still writes the header when the statement returned no rows", () => {
		expect(toCsv({ columns: ["id", "email"], rows: [] })).toBe("id,email\r\n");
	});
});

describe("toTsv", () => {
	it("escapes the delimiter, the newline and the backslash instead of quoting", () => {
		const lines = tsvLines(SOURCE);
		expect(lines[4]).toBe(
			"4\tline\\nbreak\\ttab\t\\N\t\\N\t2026-09-01 09:00:02+00",
		);
		// No quoting rule at all: a quote is just a character here.
		expect(lines[3]).toBe('3\tsay "hi"\t\\N\t\\N\t2026-09-01 09:00:01+00');
	});

	it("distinguishes NULL from the empty string", () => {
		const lines = tsvLines(SOURCE);
		expect(lines[1]?.split("\t")[2]).toBe("\\N");
		expect(lines[5]?.split("\t")[1]).toBe("");
	});

	it("escapes the backslash of a bytea literal so the value round-trips", () => {
		expect(tsvLines(SOURCE)[2]?.split("\t")[3]).toBe("\\\\x48656c6c6f");
	});
});

describe("toJson", () => {
	it("keeps null, the empty string and the bytes envelope intact", () => {
		// The lossless format: this is the answer when the NULL/empty
		// distinction matters.
		const parsed: CellValue = JSON.parse(toJson(SOURCE));
		expect(parsed).toMatchObject([
			{ id: 1, note: "plain", payload: null, blob: null },
			{ blob: { $bytes: "SGVsbG8=", length: 5 } },
			{},
			{},
			{ note: "", payload: true },
		]);
	});

	it("numbers a duplicated column so no value is lost to a key collision", () => {
		expect(
			JSON.parse(
				toJson({
					columns: ["id", "id"],
					rows: [[1, 2]],
				}),
			),
		).toEqual([{ id: 1, "id#2": 2 }]);
	});
});

describe("bytesToHexLiteral", () => {
	it("writes back a payload it cannot decode rather than losing the file", () => {
		// One unreadable cell must not cost the reader every other row.
		expect(bytesToHexLiteral("SGVsbG8=")).toBe("\\x48656c6c6f");
		expect(bytesToHexLiteral("!!!")).toBe("!!!");
	});
});

describe("exportFilename", () => {
	it("names the file after the instant it was exported", () => {
		expect(exportFilename("csv", new Date("2026-09-13T09:14:22.512Z"))).toBe(
			"senly-query-2026-09-13T09-14-22.csv",
		);
	});
});
```

- [x] **Step 2: Run it and watch it fail**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests/console-export.test.ts`
Expected: FAIL — `Failed to resolve import "../src/routes/database/console/export"`.

- [x] **Step 3: Implement the pure part**

Create `packages/studio/ui/src/routes/database/console/export.ts`:

```ts
/**
 * Query results as a file. Three formats, no wizard: the reader picks one and
 * gets bytes.
 *
 * CSV quoting, the json row assembly and the timestamped filename follow
 * data-peek's exporter — `apps/desktop/src/renderer/src/lib/export.ts` and
 * `packages/shared/src/sql-escape.ts`, MIT,
 * Copyright (c) 2024 Rohith Gilla — adapted for Senly's `CellValue` wire
 * encoding, which data-peek does not have: it exports driver values, this
 * exports the contract's json envelope.
 *
 * The conventions, because two of the three formats cannot state them and a
 * reader has to know:
 *
 *  - CSV is RFC 4180 and postgres `COPY … WITH (FORMAT csv)`: NULL is an
 *    empty unquoted field, the empty string is `""`. So `a,,b` carries a NULL
 *    and `a,"",b` carries an empty string, and a `COPY` round-trip restores
 *    both. Rows end CRLF; a newline inside a value stays literal inside its
 *    quotes.
 *  - TSV is postgres `COPY … WITH (FORMAT text)`: NULL is `\N`, and `\\`,
 *    `\t`, `\n`, `\r` are escaped rather than quoted, so a field never holds
 *    a raw delimiter and there is no quoting rule to get wrong.
 *  - JSON is the lossless one — null stays null, `""` stays `""`, and a
 *    bytea cell keeps its `{ $bytes, length }` envelope. When the difference
 *    between NULL and empty matters, export JSON.
 *
 * Two more, both deliberate: `bytea` in the flat formats is written as
 * postgres' hex literal (`\x48656c6c6f`) rather than base64, because that is
 * the form psql prints and the form that pastes back into a query; and a
 * timestamp is written exactly as the database sent it, never reformatted the
 * way `CellValueView` reformats it for display, because the console does not
 * know the column's type.
 *
 * INSERT statements are not offered. See `export-menu.tsx` for the reason the
 * reader is shown.
 */
import type { CellValue } from "../../../../src/lanes/database/contract";
import { isCellBytes, isStructuredCell } from "../../components/cell-text";
import { uniqueColumnNames } from "./results-view";

export type ExportFormat = "csv" | "tsv" | "json";

export type ExportSource = {
	/** Column names as the statement returned them; duplicates get numbered. */
	columns: string[];
	/** Rows in the order the reader is looking at, a client sort included. */
	rows: CellValue[][];
};

/** Quoting triggers, RFC 4180: the delimiter, the quote and both newlines. */
const CSV_QUOTED = /[",\r\n]/;

/**
 * base64 to postgres' hex literal. `Buffer` is banned in shipped package
 * source (oxlint.config.ts:91-109), and `atob` is in every browser and in
 * node since 16, so the decode is by hand. A payload `atob` refuses comes
 * back as the base64 it arrived as: one unreadable cell must not cost the
 * reader every other row.
 */
export const bytesToHexLiteral = (base64: string): string => {
	let binary = "";
	try {
		binary = atob(base64);
	} catch {
		return base64;
	}
	let hex = "\\x";
	for (let index = 0; index < binary.length; index += 1) {
		hex += (binary.charCodeAt(index) & 0xff).toString(16).padStart(2, "0");
	}
	return hex;
};

/**
 * One cell as flat text, before a format's own escaping. `null` is absence
 * rather than emptiness, so it is the one value this cannot answer with a
 * string — each format spells it its own way.
 */
const flatText = (value: CellValue): string | null => {
	if (value === null) return null;
	if (isCellBytes(value)) return bytesToHexLiteral(value.$bytes);
	if (isStructuredCell(value)) return JSON.stringify(value);
	return String(value);
};

export const csvField = (value: CellValue): string => {
	const text = flatText(value);
	if (text === null) return "";
	// The empty string is quoted precisely so it cannot be read as a NULL.
	if (text === "" || CSV_QUOTED.test(text)) {
		return `"${text.replace(/"/g, '""')}"`;
	}
	return text;
};

export const tsvField = (value: CellValue): string => {
	const text = flatText(value);
	if (text === null) return "\\N";
	// Backslash first, or the escapes introduced below would be escaped again.
	return text
		.replace(/\\/g, "\\\\")
		.replace(/\t/g, "\\t")
		.replace(/\n/g, "\\n")
		.replace(/\r/g, "\\r");
};

export const toCsv = (source: ExportSource): string => {
	const header = uniqueColumnNames(source.columns);
	const lines = [header.map((name) => csvField(name)).join(",")];
	for (const row of source.rows) {
		lines.push(
			header.map((_name, index) => csvField(row[index] ?? null)).join(","),
		);
	}
	return `${lines.join("\r\n")}\r\n`;
};

export const toTsv = (source: ExportSource): string => {
	const header = uniqueColumnNames(source.columns);
	const lines = [header.map((name) => tsvField(name)).join("\t")];
	for (const row of source.rows) {
		lines.push(
			header.map((_name, index) => tsvField(row[index] ?? null)).join("\t"),
		);
	}
	return `${lines.join("\n")}\n`;
};

export const toJson = (source: ExportSource): string => {
	const header = uniqueColumnNames(source.columns);
	const records = source.rows.map((row) => {
		const record: Record<string, CellValue> = {};
		header.forEach((name, index) => {
			record[name] = row[index] ?? null;
		});
		return record;
	});
	return `${JSON.stringify(records, null, 2)}\n`;
};

export const serializeExport = (
	source: ExportSource,
	format: ExportFormat,
): string => {
	if (format === "csv") return toCsv(source);
	if (format === "tsv") return toTsv(source);
	return toJson(source);
};

export const exportMimeType = (format: ExportFormat): string => {
	if (format === "csv") return "text/csv;charset=utf-8";
	if (format === "tsv") return "text/tab-separated-values;charset=utf-8";
	return "application/json;charset=utf-8";
};

/** `senly-query-2026-09-13T09-14-22.csv`: sortable, and unique per second. */
export const exportFilename = (format: ExportFormat, at: Date): string =>
	`senly-query-${at.toISOString().slice(0, 19).replace(/[:.]/g, "-")}.${format}`;
```

- [x] **Step 4: Run the tests**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests/console-export.test.ts`
Expected: 14 passed.

- [x] **Step 5: Build the menu and the download**

Create `packages/studio/ui/src/routes/database/console/export-menu.tsx`:

```tsx
/**
 * ⌘E, and the only part of exporting that needs a document.
 *
 * The anchor-click download is lifted from data-peek's `downloadFile` —
 * `apps/desktop/src/renderer/src/lib/export.ts`, MIT,
 * Copyright (c) 2024 Rohith Gilla.
 */
import { Button } from "@senly/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@senly/ui/dropdown-menu";
import { useHotkey } from "@tanstack/react-hotkeys";
import type { RawHotkey } from "@tanstack/react-hotkeys";
import { Copy, Download, FileCode2 } from "lucide-react";
import { useState } from "react";
import type { ReactElement } from "react";

import { exportFilename, exportMimeType, serializeExport } from "./export";
import type { ExportFormat, ExportSource } from "./export";

import "./console.css";

const EXPORT_HOTKEY: RawHotkey = { key: "E", mod: true };

const FORMATS: { format: ExportFormat; label: string; note: string }[] = [
	{
		format: "csv",
		label: "CSV",
		note: "RFC 4180. NULL is an empty field; an empty string is quoted.",
	},
	{
		format: "tsv",
		label: "TSV",
		note: "Postgres text format. NULL is \\N; tabs and newlines are escaped.",
	},
	{
		format: "json",
		label: "JSON",
		note: "The lossless one: null stays null, an empty string stays empty, and bytea keeps its envelope.",
	},
];

const download = (text: string, filename: string, mimeType: string): void => {
	const url = URL.createObjectURL(new Blob([text], { type: mimeType }));
	const link = document.createElement("a");
	link.href = url;
	link.download = filename;
	document.body.append(link);
	link.click();
	link.remove();
	URL.revokeObjectURL(url);
};

export const ConsoleExportMenu = ({
	source,
	truncated,
	disabled,
}: {
	source: ExportSource;
	truncated: boolean;
	disabled: boolean;
}): ReactElement => {
	const [open, setOpen] = useState(false);

	useHotkey(EXPORT_HOTKEY, () => setOpen(true), { enabled: !disabled });

	const save = (format: ExportFormat): void => {
		download(
			serializeExport(source, format),
			exportFilename(format, new Date()),
			exportMimeType(format),
		);
	};

	return (
		<DropdownMenu open={open} onOpenChange={setOpen}>
			<DropdownMenuTrigger
				render={<Button variant="ghost" size="xs" />}
				disabled={disabled}
				title="Export these rows (⌘E)"
			>
				<Download size={12} aria-hidden="true" />
				Export
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end">
				{/* The file is capped exactly as the grid is, and the label says
				    so: a 500-row export of a larger result is not the result. */}
				<DropdownMenuLabel>
					{`Export ${source.rows.length} rows${truncated ? " (capped)" : ""}`}
				</DropdownMenuLabel>
				{FORMATS.map((item) => (
					<DropdownMenuItem
						key={`download-${item.format}`}
						title={item.note}
						onClick={() => save(item.format)}
					>
						<Download size={14} aria-hidden="true" />
						Download {item.label}
					</DropdownMenuItem>
				))}
				<DropdownMenuSeparator />
				{FORMATS.map((item) => (
					<DropdownMenuItem
						key={`copy-${item.format}`}
						title={item.note}
						onClick={() => {
							void navigator.clipboard?.writeText(
								serializeExport(source, item.format),
							);
						}}
					>
						<Copy size={14} aria-hidden="true" />
						Copy {item.label}
					</DropdownMenuItem>
				))}
				<DropdownMenuSeparator />
				{/* Shown disabled rather than hidden: a missing format reads as
				    an oversight, and this one is a decision. */}
				<DropdownMenuItem
					disabled
					title="A console result has no single source table — a join has two, an expression none — and the wire contract carries no per-column table identity, so an INSERT would have to invent a table name. Export from a table page, which has one."
				>
					<FileCode2 size={14} aria-hidden="true" />
					INSERT statements — needs a target table
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
};
```

- [x] **Step 6: Mount it in the results bar**

Modify `packages/studio/ui/src/routes/database/console/results.tsx`. Three
edits, anchored on named constructs.

Add the import beside the others:

```tsx
import { ConsoleExportMenu } from "./export-menu";
```

Give `ResultsBar` the rows the reader is actually looking at — sorted, which
is why they come from the caller and not from `statement.rows` — by extending
its props and rendering the menu left of the telemetry:

```tsx
const ResultsBar = ({
	statement,
	rows,
	columns,
	totalMs,
	statementCount,
	running,
	onCancel,
}: {
	statement: StatementResult;
	rows: StatementResult["rows"];
	columns: DataGridColumn[];
	totalMs: number;
	statementCount: number;
	running: boolean;
	onCancel: () => void;
}): ReactElement => (
	<div className="db-toolbar db-console__bar">
		<span className="db-toolbar__range">{rowCountLabel(statement)}</span>
		{statement.truncated ? (
			<Badge variant="outline" className="db-console__cap">
				capped at {statement.rowCount}
			</Badge>
		) : null}

		<div className="db-toolbar__spacer" />

		{running ? <CancelButton onCancel={onCancel} /> : null}

		{/* What the reader sees is what they get: the sorted rows and the
		    grid's own column names, suffixes included. */}
		<ConsoleExportMenu
			source={{ columns: columns.map((column) => column.id), rows }}
			truncated={statement.truncated}
			disabled={running || rows.length === 0}
		/>

		<span
			className="db-toolbar__took"
			title="Time this statement spent in the lane"
		>
			{Math.round(statement.tookMs)}ms
		</span>
		{statementCount > 1 ? (
			<span
				className="db-toolbar__took"
				title="Time the whole run spent in the lane"
			>
				{Math.round(totalMs)}ms total
			</span>
		) : null}
	</div>
);
```

and pass them at the one call site, in `QueryResults`' return:

```tsx
<ResultsBar
	statement={statement}
	rows={rows}
	columns={columns}
	totalMs={result === null ? 0 : result.totalMs}
	statementCount={statements.length}
	running={running}
	onCancel={onCancel}
/>
```

- [x] **Step 7: Style the trigger**

Append to `packages/studio/ui/src/routes/database/console/console.css`, after
Task 8's block:

```css
/* --- export (Task 9) ----------------------------------------------------- */

.db-console__bar .senly-button[data-slot="dropdown-menu-trigger"] {
	flex: none;
	gap: 4px;
	height: 24px;
	padding: 0 8px;
}
```

- [x] **Step 8: Verify the download in a real browser**

Unit tests prove the bytes; only a browser proves the file. With the fixture
app and the connector running (`apps/studio-fixture`, the same harness the
plan's final verification task uses):

1. Run `select 1 as id, 'has, comma' as note, null as missing, '' as blank;`
   in the console.
2. ⌘E, `Download CSV`. Open the file: the header is
   `id,note,missing,blank`, the row is `1,"has, comma",,""`. The third field
   is empty and the fourth is `""` — NULL and the empty string, distinct.
3. ⌘E, `Copy JSON`, paste: `"missing": null` and `"blank": ""`.
4. Run `select * from orders;` against the fixture's 40,000 rows. The bar
   reads `500+ rows` with `capped at 500`, the notice says it is a cap, and
   the menu label reads `Export 500 rows (capped)`.
5. Sort a column, and confirm the notice gains the "reorders only these 500
   rows" sentence and that the exported CSV is in the sorted order.

- [x] **Step 9: Run the three suites and commit**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests/console-results-view.test.ts ui/tests/console-explain-view.test.ts ui/tests/console-export.test.ts`
Expected: 53 passed (16 + 23 + 14).

```bash
git add packages/studio/ui/src/routes/database/console/export.ts packages/studio/ui/src/routes/database/console/export-menu.tsx packages/studio/ui/src/routes/database/console/results.tsx packages/studio/ui/src/routes/database/console/console.css packages/studio/ui/tests/console-export.test.ts
git commit -m "feat(studio): export a console result as csv, tsv or json"
```

---

### What Tasks 7-9 hand to the plan's final verification task

These need a browser and belong in the plan's verification task rather than in
a unit test, since `ui/tests` has no DOM harness by choice. Each is a
statement to run and a thing to look at:

1. `select 1; select 2; select 3; select 4; select 5; select 6;` — six tabs,
   each with its count; clicking one swaps the grid; ⌘↵ from the editor resets
   the strip to the first tab.
2. `select;` beside a real statement — the `empty` panel reads "No result set"
   and does not render an empty grid.
3. `select * from orders;` — `500+ rows`, `capped at 500`, and the notice.
   Then sort a column and read the second sentence.
4. `explain (analyze, format json) select c.region, count(*) from orders o join
customers c on c.id = o.customer_id where c.region = 'KE' group by c.region;`
   — a tree of five rows; the `slowest` chip on the hash join, not on the
   root; the bar widest on that row; `Planning Time` and `Execution Time` as
   detail lines under the root only.
5. The same query without `analyze` — planned rows and cost render, the time
   column reads `—`, and nothing claims a share of a run that was not measured.
6. `explain (analyze, format json) select o.id from customers c join orders o
on o.customer_id = c.id where c.id < 40 and (o.total_cents % 7) = 3;` — the
   root chip reads `15× more rows than planned`, and the `slowest` chip is on
   the bitmap index scan, four levels down.
7. A partitioned table's plan (or any plan over 40 nodes) — the fold, the
   `+N nodes · x%` chip, `Expand all`, and arrow-key walking with
   ArrowRight/ArrowLeft folding.
8. Both themes on the tree: the misestimate chip and the `slowest` badge stay
   legible, and the bar is visible without being the only thing carrying the
   number.
9. `explain select 1;` (no `FORMAT JSON`) — the connector downgrades it to
   `rows` and the text lines render in the grid, no tree and no error.

## Decisions and findings behind Tasks 10-12

Six things were settled before these tasks were written, plus one unverified
claim. An implementer who hits them mid-task will otherwise assume the plan is
wrong.

**1. The command palette already exists — nothing here builds one.**
`packages/studio/ui/src/shell/command-palette.tsx` is a working ⌘K palette
(filter input, roving `role="listbox"`, `Kbd` badge per action), fed by
`packages/studio/ui/src/shell/action-registry.tsx`: `useRegisterActions`
contributes actions for as long as a component is mounted, `ActionHotkeys`
binds every action that declares one, and `root-layout.tsx:438-494` already
registers the Studio and Navigation groups. So the spec's "⌘K everywhere"
(`:593`) and "the palette doubles as the shortcut reference" (`:594-595`) are
already true, and the console's job is to _contribute three actions_, not to
build a subsystem. Task 11 adds a `SQL console` group with three entries; the
palette lists them with their shortcuts for free, and they disappear when the
console unmounts because registration is mount-scoped.

What the console does need, and what the palette is the wrong shape for, is a
**picker**: a list of run history and saved queries is data, not commands, and
50 history rows contributed as `StudioAction`s would drown the palette's
actual commands. Task 11 therefore adds two small dialogs that reuse the
palette's own markup and CSS classes (`.studio-palette`,
`.studio-palette__input`, `.studio-palette__list`, `.studio-palette__item`)
so they look and drive identically, with the palette entries as their keyboard
front door. That is the minimum that serves the console.

**2. Neither store may be keyed on `client.id`.** `useDatabaseClient`
(`packages/studio/ui/src/routes/database/client.ts:10-16`) hands back a client
whose `id` is `` `${pairing.port}:${pairing.token.slice(0, 8)}` ``
(`ui/src/lib/connector.ts:71`). Both halves are per-run: the connector
**rotates its token on every start** (`ui/src/lib/pairing.ts:8-12` says so in
as many words) and binds anywhere in **4983-4993**. A history keyed on that is
emptied by every connector restart — which is the single most common event in
a development session. The batch context says to read `client.id` and use it;
this is the one place the slice diverges from the brief, deliberately, and the
divergence is in the same direction the brief's _reason_ points ("one Studio
install pairs with different instances and their histories must not bleed"):
what identifies the instance is the app, not the run.

The key is therefore the handshake: `` `${environment}:${appName}` ``, which
survives restarts and port drift and still separates two different apps, and a
development instance from a production one. `DraftEditorSlice` exports exactly
that function for its editor draft, so all three stores share one scope string:

```ts
export const consoleScopeKey = (handshake: Handshake): string =>
	`${handshake.environment}:${handshake.appName}`;
```

from `packages/studio/ui/src/routes/database/console/draft.ts`. No encoding is
applied or needed: the value is a localStorage key suffix, which accepts an
arbitrary string. If that module is not in the tree when Task 10 is
implemented, add those two lines to `history.ts` and export them from there
instead, and have `draft.ts` import them — one definition either way.

**3. History deduplicates consecutive identical runs; it does not
deduplicate repeats.** Tuning a statement is a loop of ⌘↵ on a document that
barely changes, and without collapsing, ten presses evict ten real entries and
the window of history is gone. So a run whose `sql` is identical to the newest
entry _replaces_ that entry, carrying the newer timestamp, timing and outcome.
A repeat that is not consecutive is kept: coming back to a query after running
something else is a different point in the session's story, and losing it
would break the "what did I run before this broke" question history exists to
answer. The cost, stated: a failure followed by an identical failure shows as
one entry, so history records that a statement failed, not how many times.

**4. History is capped twice, and the second cap is why.** 100 entries (the
data-peek number, `packages/shared/src/index.ts:2038`) **and** a 262 144
character budget over the stored SQL. The character budget is not decoration:
`QUERY_SQL_MAX_CHARS` is 100 000, so 100 entries at the wire maximum is 10 MB
against a ~5 MB localStorage origin quota — the entry cap alone guarantees the
quota failure. The one entry the caps never drop is the newest, even if it
alone is over budget: an editor that loses the run you just made is exactly
the failure this must not have.

**5. Saved queries keep name, SQL and two timestamps. Everything else
data-peek has is cut.** `SavedQuery` there
(`/tmp/data-peek/packages/shared/src/index.ts:1680-1705`) carries `folder`,
`tags[]`, `isPinned`, `usageCount`, `lastUsedAt`, `description` and
`connectionId`, plus a whole second `Snippet` type with Monaco placeholder
templates (`:1723-1742`) and an `increment-usage` IPC handler
(`saved-queries-handlers.ts:73-91`). Cut, by name: **folders** (hierarchy for
a list that fits on one screen), **tags** (a second taxonomy over the same
list), **pins** (ordering by `updatedAt` already floats what you work on),
**usage counts and `lastUsedAt`** (telemetry nothing reads — it existed to
sort by, and `updatedAt` sorts), **descriptions** (the SQL is the
description; the name is the summary), **`connectionId`** (the whole store is
already per-connector, so a per-entry connection is a second answer to a
question already answered), and **snippets/templates** (a template language is
a feature, not a field). What remains is what a picker needs to find a query
again. Saved queries are scoped per connector like history, for the reason
that makes them useful at all: a saved query names _this_ app's tables.

**6. Unlike history, a full saved-query store refuses rather than evicts.**
History is a record of what happened and the oldest of it is the least
valuable, so eviction is correct. A saved query is the reader's own authored
work, and silently deleting authored work to make room for more authored work
is not a trade a tool gets to make. At `SAVED_MAX_ENTRIES` a _new_ name is
refused with a reason the dialog shows; updating an existing one always
succeeds, because it does not grow the list.

`[UNCONFIRMED]` — **whether `@tanstack/react-hotkeys` calls
`preventDefault()` on a bound key.** Task 11 binds `Mod+S` for "Save this
query…", which is also the browser's Save Page shortcut. The action runs
either way (the library dispatches before the browser's default in every
implementation of this shape), so the worst case is the browser's save sheet
opening on top of the dialog. Fallback if that happens, one line in
`ConsolePickers`: a `keydown` listener on `window` that calls
`event.preventDefault()` for `(event.metaKey || event.ctrlKey) && event.key
=== "s"` while the console is mounted. The binding is mount-scoped to the
console page, so nothing outside `/database/console` is affected either way.

---

### Task 10: Query history in localStorage, per connector

**Files:**

- Create: `packages/studio/ui/src/routes/database/console/history.ts`
- Test: `packages/studio/ui/tests/sql-history.test.ts`

Not touched by this task: `console/index.tsx`, `console/draft.ts`,
`console/search.ts`, `console/editor.tsx`, `console/results.tsx` (all
`DraftEditorSlice`'s / the results slice's), `packages/studio/src/**` (server),
and `ui/src/styles/studio.css`. This task adds no React: `history.ts` imports
`zod` and the lane contract and nothing else, which is what lets every hard
case below be proven without a DOM.

**Interfaces:**

- Consumes: `databaseErrorCodeSchema` and `DatabaseErrorCode` from
  `packages/studio/src/lanes/database/contract.ts:189-198` (already exported at
  HEAD); `QueryResult` from the same file (added by the server slice's Task 1);
  `consoleScopeKey(handshake: Handshake): string` from
  `packages/studio/ui/src/routes/database/console/draft.ts`.
- Produces, all consumed by Task 11:

```ts
export const HISTORY_MAX_ENTRIES = 100;
export const HISTORY_MAX_CHARS = 262_144;
export const HISTORY_KEY_PREFIX = "senly-studio.sql-history.";

export const historyKey: (scope: string) => string;
export const historyEntrySchema: z.ZodType<HistoryEntry>;
export type HistoryEntry = {
	id: string;
	sql: string;
	at: number;
	tookMs: number;
	rowCount: number;
	statements: number;
	errorCode: DatabaseErrorCode | null;
};

export const parseHistory: (raw: string | null) => HistoryEntry[];
export const capHistory: (entries: HistoryEntry[]) => HistoryEntry[];
export const recordEntry: (
	entries: HistoryEntry[],
	next: HistoryEntry,
) => HistoryEntry[];

export type RunOutcome = {
	id: string;
	sql: string;
	at: number;
	elapsedMs: number;
	result: QueryResult | null;
	errorCode: DatabaseErrorCode | null;
};
export const historyEntryFromRun: (outcome: RunOutcome) => HistoryEntry;

export const queryLabel: (sql: string) => string;
export const historyMeta: (entry: HistoryEntry) => string;
export const matchesNeedle: (haystack: string, needle: string) => boolean;

export type HistoryStore = {
	list(): HistoryEntry[];
	record(entry: HistoryEntry): HistoryEntry[];
	remove(id: string): HistoryEntry[];
	clear(): HistoryEntry[];
	persisted(): boolean;
};
export const createHistoryStore: (input: {
	storage: Storage;
	scope: string;
}) => HistoryStore;
```

`createHistoryStore` is the only function that touches `Storage`, and it never
throws: every mutator answers with the list the caller should render, whether
or not the write landed.

---

- [x] **Step 1: Write the failing test**

Create `packages/studio/ui/tests/sql-history.test.ts`. The fake storage is the
one `ui/tests/pairing.test.ts:8-24` already uses, extended with a quota switch
— that is the only way to reach the branch, since no browser lets you set the
quota.

```ts
import { describe, expect, it } from "vitest";

import {
	capHistory,
	createHistoryStore,
	historyEntryFromRun,
	historyKey,
	historyMeta,
	HISTORY_MAX_ENTRIES,
	matchesNeedle,
	parseHistory,
	queryLabel,
} from "../src/routes/database/console/history";
import type { HistoryEntry } from "../src/routes/database/console/history";

type FakeStorage = Storage & {
	/** Throw `QuotaExceededError` from `setItem` until this is lowered. */
	limit: number;
};

const fakeStorage = (): FakeStorage => {
	const entries = new Map<string, string>();
	const storage = {
		limit: Number.POSITIVE_INFINITY,
		get length() {
			return entries.size;
		},
		clear: () => entries.clear(),
		getItem: (key: string) => entries.get(key) ?? null,
		key: (index: number) => Array.from(entries.keys())[index] ?? null,
		removeItem: (key: string) => {
			entries.delete(key);
		},
		setItem: (key: string, value: string) => {
			let used = value.length;
			for (const [name, held] of entries) {
				if (name !== key) used += held.length;
			}
			if (used > storage.limit) {
				throw new DOMException("quota", "QuotaExceededError");
			}
			entries.set(key, value);
		},
	};
	return storage;
};

const SCOPE = "development:senly-fixture";
const OTHER = "development:other-app";

const entry = (over: Partial<HistoryEntry> = {}): HistoryEntry => ({
	id: "run-1",
	sql: "select 1",
	at: 1_757_000_000_000,
	tookMs: 4,
	rowCount: 1,
	statements: 1,
	errorCode: null,
	...over,
});

describe("query history storage", () => {
	it("records a run and finds it again after a reload", () => {
		const storage = fakeStorage();
		createHistoryStore({ storage, scope: SCOPE }).record(entry());

		// A reload is a second store over the same storage — nothing else.
		const reloaded = createHistoryStore({ storage, scope: SCOPE });

		expect(reloaded.list()).toEqual([entry()]);
		expect(reloaded.persisted()).toBe(true);
	});

	it("collapses a consecutive re-run into one entry carrying the latest outcome", () => {
		const store = createHistoryStore({ storage: fakeStorage(), scope: SCOPE });
		store.record(entry({ id: "a", sql: "select 1", tookMs: 9 }));

		const after = store.record(
			entry({ id: "b", sql: "select 1", tookMs: 3, rowCount: 7 }),
		);

		expect(after).toHaveLength(1);
		expect(after[0]).toMatchObject({ id: "b", tookMs: 3, rowCount: 7 });
	});

	it("keeps a repeat that is not consecutive", () => {
		const store = createHistoryStore({ storage: fakeStorage(), scope: SCOPE });
		store.record(entry({ id: "a", sql: "select 1" }));
		store.record(entry({ id: "b", sql: "select 2" }));

		const after = store.record(entry({ id: "c", sql: "select 1" }));

		expect(after.map((row) => row.id)).toEqual(["c", "b", "a"]);
	});

	it("evicts the oldest once the entry cap is reached", () => {
		const store = createHistoryStore({ storage: fakeStorage(), scope: SCOPE });
		for (let index = 0; index <= HISTORY_MAX_ENTRIES; index++) {
			store.record(entry({ id: `run-${index}`, sql: `select ${index}` }));
		}

		const list = store.list();

		expect(list).toHaveLength(HISTORY_MAX_ENTRIES);
		expect(list[0]?.id).toBe(`run-${HISTORY_MAX_ENTRIES}`);
		expect(list.at(-1)?.id).toBe("run-1");
	});

	it("evicts by character budget but never drops the run just made", () => {
		const store = createHistoryStore({ storage: fakeStorage(), scope: SCOPE });
		store.record(entry({ id: "small", sql: "select 1" }));

		// One statement larger than the whole budget: the caps must still
		// keep it, because losing the run you just made is the one
		// unacceptable outcome.
		const huge = entry({ id: "huge", sql: "s".repeat(300_000) });
		const after = store.record(huge);

		expect(after.map((row) => row.id)).toEqual(["huge"]);
	});

	it("never throws when the quota is exhausted, and says it did not persist", () => {
		const storage = fakeStorage();
		storage.limit = 0;
		const store = createHistoryStore({ storage, scope: SCOPE });

		const after = store.record(entry({ id: "kept", sql: "select 1" }));

		// The session's history stays on screen; only the disk copy is lost.
		expect(after.map((row) => row.id)).toEqual(["kept"]);
		expect(store.persisted()).toBe(false);
		expect(storage.getItem(historyKey(SCOPE))).toBeNull();
	});

	it("frees other connectors' history before shrinking its own", () => {
		const storage = fakeStorage();
		createHistoryStore({ storage, scope: OTHER }).record(
			entry({ id: "stale", sql: "x".repeat(400) }),
		);
		const store = createHistoryStore({ storage, scope: SCOPE });
		storage.limit = 600;

		const after = store.record(entry({ id: "mine", sql: "y".repeat(200) }));

		expect(after.map((row) => row.id)).toEqual(["mine"]);
		expect(store.persisted()).toBe(true);
		expect(storage.getItem(historyKey(OTHER))).toBeNull();
	});

	it("drops only the entries a corrupt payload ruined", () => {
		const storage = fakeStorage();
		storage.setItem(
			historyKey(SCOPE),
			JSON.stringify([entry({ id: "good" }), { id: 7 }, "nonsense"]),
		);

		expect(
			createHistoryStore({ storage, scope: SCOPE })
				.list()
				.map((row) => row.id),
		).toEqual(["good"]);

		storage.setItem(historyKey(SCOPE), "{not json at all");
		expect(createHistoryStore({ storage, scope: SCOPE }).list()).toEqual([]);
	});

	it("keeps two connectors' histories apart", () => {
		const storage = fakeStorage();
		createHistoryStore({ storage, scope: SCOPE }).record(entry({ id: "mine" }));
		createHistoryStore({ storage, scope: OTHER }).record(
			entry({ id: "theirs", sql: "select 2" }),
		);

		expect(
			createHistoryStore({ storage, scope: SCOPE })
				.list()
				.map((row) => row.id),
		).toEqual(["mine"]);
		expect(
			createHistoryStore({ storage, scope: OTHER })
				.list()
				.map((row) => row.id),
		).toEqual(["theirs"]);
	});

	it("removes one entry and clears the rest", () => {
		const storage = fakeStorage();
		const store = createHistoryStore({ storage, scope: SCOPE });
		store.record(entry({ id: "a", sql: "select 1" }));
		store.record(entry({ id: "b", sql: "select 2" }));

		expect(store.remove("a").map((row) => row.id)).toEqual(["b"]);
		expect(store.clear()).toEqual([]);
		expect(createHistoryStore({ storage, scope: SCOPE }).list()).toEqual([]);
	});

	it("keeps the newest when the stored payload is over the caps", () => {
		const overflowing = [
			entry({ id: "newest", sql: "select 0" }),
			...Array.from({ length: HISTORY_MAX_ENTRIES + 5 }, (_, index) =>
				entry({ id: `old-${index}`, sql: `select ${index + 1}` }),
			),
		];

		const capped = capHistory(overflowing);

		expect(capped).toHaveLength(HISTORY_MAX_ENTRIES);
		expect(capped[0]?.id).toBe("newest");
	});
});

describe("historyEntryFromRun", () => {
	it("sums the rows of every statement and prefers the server's own total", () => {
		const built = historyEntryFromRun({
			id: "run-9",
			sql: "select 1; select 2",
			at: 1_757_000_000_000,
			elapsedMs: 120,
			result: {
				totalMs: 31.5,
				statements: [
					{
						index: 0,
						sql: "select 1",
						kind: "rows",
						columns: ["a"],
						rows: [],
						rowCount: 3,
						truncated: false,
						tookMs: 10,
					},
					{
						index: 1,
						sql: "select 2",
						kind: "rows",
						columns: ["b"],
						rows: [],
						rowCount: 4,
						truncated: false,
						tookMs: 21.5,
					},
				],
			},
			errorCode: null,
		});

		// 120ms is the round trip; 31.5ms is what the database actually spent.
		expect(built).toMatchObject({
			rowCount: 7,
			statements: 2,
			tookMs: 31.5,
			errorCode: null,
		});
	});

	it("records the failure's code and the wall clock when there is no result", () => {
		const built = historyEntryFromRun({
			id: "run-10",
			sql: "select * from nope",
			at: 1_757_000_000_000,
			elapsedMs: 84,
			result: null,
			errorCode: "query_failed",
		});

		expect(built).toMatchObject({
			rowCount: 0,
			statements: 0,
			tookMs: 84,
			errorCode: "query_failed",
		});
	});
});

describe("history labels", () => {
	it("labels a run by its statement, collapsed onto one line", () => {
		expect(queryLabel("select *\n  from customers\n where id = 1")).toBe(
			"select * from customers where id = 1",
		);
	});

	it("clips a long statement rather than letting the row grow", () => {
		const label = queryLabel(`select ${"column_name, ".repeat(40)}1`);

		expect(label).toHaveLength(72);
		expect(label.endsWith("…")).toBe(true);
	});

	it("reads a run's outcome without the caller formatting anything", () => {
		expect(historyMeta({ ...entry(), rowCount: 1, tookMs: 4.2 })).toBe(
			"1 row · 4 ms",
		);
		expect(historyMeta({ ...entry(), rowCount: 40, tookMs: 12.6 })).toBe(
			"40 rows · 13 ms",
		);
		expect(
			historyMeta({ ...entry(), errorCode: "timeout", tookMs: 10_000 }),
		).toBe("timeout · 10000 ms");
	});

	it("matches a needle against the sql and ignores case and padding", () => {
		expect(matchesNeedle("select * from CUSTOMERS", "  customers ")).toBe(true);
		expect(matchesNeedle("select * from customers", "invoices")).toBe(false);
		// An empty box shows everything rather than nothing.
		expect(matchesNeedle("anything", "   ")).toBe(true);
	});
});

describe("parseHistory", () => {
	it("answers an empty list for an absent key", () => {
		expect(parseHistory(null)).toEqual([]);
	});
});
```

- [x] **Step 2: Run it and watch it fail**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests/sql-history.test.ts`
Expected: FAIL before a single case runs — the file cannot be collected, with
`Failed to resolve import "../src/routes/database/console/history" from "ui/tests/sql-history.test.ts"`.

- [x] **Step 3: Implement**

Create `packages/studio/ui/src/routes/database/console/history.ts`:

```ts
import * as z from "zod";

import { databaseErrorCodeSchema } from "../../../../../src/lanes/database/contract";
import type {
	DatabaseErrorCode,
	QueryResult,
} from "../../../../../src/lanes/database/contract";

/**
 * The console's run trail: what was executed, when, and how it went.
 *
 * localStorage, no backend — the spec's choice, and the right one: a trail
 * through someone else's database is the reader's, and a dev tool has no
 * business writing it to the app's disk.
 *
 * Everything here is pure except `createHistoryStore`, which is the only
 * function that touches `Storage`. That split is what lets the cases that
 * actually matter — an exhausted quota, a corrupt payload, eviction — be
 * proven without a DOM.
 */

/** data-peek's number (`packages/shared/src/index.ts`), per connector. */
export const HISTORY_MAX_ENTRIES = 100;

/**
 * The second cap, and the load-bearing one. `QUERY_SQL_MAX_CHARS` is 100_000,
 * so 100 entries at the wire maximum is 10MB against a ~5MB origin quota: the
 * entry cap alone guarantees the failure it is supposed to prevent.
 */
export const HISTORY_MAX_CHARS = 262_144;

export const HISTORY_KEY_PREFIX = "senly-studio.sql-history.";

/**
 * Keyed on the connector's *identity*, never on its pairing. The token
 * rotates on every connector start and the port floats across 4983-4993, so
 * a key derived from either empties the history on every restart — which is
 * the most common event in a development session.
 */
export const historyKey = (scope: string): string =>
	`${HISTORY_KEY_PREFIX}${scope}`;

export const historyEntrySchema = z.object({
	id: z.string().min(1),
	sql: z.string().min(1),
	/** Epoch ms, so the entry survives JSON without a revive step. */
	at: z.number().int().nonnegative(),
	tookMs: z.number().nonnegative(),
	rowCount: z.number().int().nonnegative(),
	statements: z.number().int().nonnegative(),
	errorCode: databaseErrorCodeSchema.nullable(),
});

export type HistoryEntry = z.infer<typeof historyEntrySchema>;

/**
 * Parse at the boundary: `JSON.parse` answers `any`, and a payload another
 * build (or a devtools edit) wrote is not ours to trust. One bad row costs
 * that row, not the whole trail.
 */
export const parseHistory = (raw: string | null): HistoryEntry[] => {
	if (raw === null) return [];
	const decoded = ((): unknown => {
		try {
			return JSON.parse(raw);
		} catch {
			return null;
		}
	})();
	const rows = z.array(z.unknown()).safeParse(decoded);
	if (!rows.success) return [];
	return rows.data.flatMap((row) => {
		const parsed = historyEntrySchema.safeParse(row);
		return parsed.success ? [parsed.data] : [];
	});
};

/**
 * Newest-first in, newest-first out. The newest entry is kept even when it
 * alone exceeds the character budget: an editor that loses the run you just
 * made is the one outcome worth no amount of tidiness.
 */
export const capHistory = (entries: HistoryEntry[]): HistoryEntry[] => {
	const kept: HistoryEntry[] = [];
	let chars = 0;
	for (const entry of entries) {
		if (kept.length >= HISTORY_MAX_ENTRIES) break;
		chars += entry.sql.length;
		if (chars > HISTORY_MAX_CHARS && kept.length > 0) break;
		kept.push(entry);
	}
	return kept;
};

/**
 * Tuning a statement is a loop of ⌘↵ on a document that barely changes, so a
 * run identical to the newest entry replaces it rather than pushing it down —
 * ten presses would otherwise evict ten real entries. A repeat that is *not*
 * consecutive is kept: returning to a query after running something else is a
 * different point in the session, and "what did I run before this broke" is
 * the question history exists to answer.
 */
export const recordEntry = (
	entries: HistoryEntry[],
	next: HistoryEntry,
): HistoryEntry[] => {
	const newest = entries[0];
	const rest =
		newest !== undefined && newest.sql === next.sql
			? entries.slice(1)
			: entries;
	return capHistory([next, ...rest]);
};

export type RunOutcome = {
	id: string;
	sql: string;
	at: number;
	/** Round-trip wall clock, the only timing a failed run has. */
	elapsedMs: number;
	result: QueryResult | null;
	errorCode: DatabaseErrorCode | null;
};

export const historyEntryFromRun = (outcome: RunOutcome): HistoryEntry => {
	const statements = outcome.result?.statements ?? [];
	let rowCount = 0;
	for (const statement of statements) rowCount += statement.rowCount;
	return {
		id: outcome.id,
		sql: outcome.sql,
		at: outcome.at,
		// The server's own total is the honest number when there is one; the
		// wall clock includes the round trip, which is all a failure leaves.
		tookMs: outcome.result?.totalMs ?? outcome.elapsedMs,
		rowCount,
		statements: statements.length,
		errorCode: outcome.errorCode,
	};
};

const LABEL_MAX_CHARS = 72;

/** One line of the statement, for a picker row that must not grow. */
export const queryLabel = (sql: string): string => {
	const collapsed = sql.replace(/\s+/g, " ").trim();
	if (collapsed.length <= LABEL_MAX_CHARS) return collapsed;
	return `${collapsed.slice(0, LABEL_MAX_CHARS - 1)}…`;
};

export const historyMeta = (entry: HistoryEntry): string => {
	const took = `${Math.round(entry.tookMs)} ms`;
	if (entry.errorCode !== null) return `${entry.errorCode} · ${took}`;
	return `${entry.rowCount === 1 ? "1 row" : `${entry.rowCount} rows`} · ${took}`;
};

export const matchesNeedle = (haystack: string, needle: string): boolean => {
	const trimmed = needle.trim();
	// An empty box shows everything: a filter nobody typed filters nothing.
	if (trimmed === "") return true;
	return haystack.toLowerCase().includes(trimmed.toLowerCase());
};

export type HistoryStore = {
	list(): HistoryEntry[];
	record(entry: HistoryEntry): HistoryEntry[];
	remove(id: string): HistoryEntry[];
	clear(): HistoryEntry[];
	/** False once a write was dropped, so the picker can say so. */
	persisted(): boolean;
};

/** Locked-down browsers throw from `getItem` itself, not only from writes. */
const readRaw = (storage: Storage, key: string): string | null => {
	try {
		return storage.getItem(key);
	} catch {
		return null;
	}
};

/**
 * Another connector's trail is the cheapest thing in the origin: free it
 * before touching the reader's current one. Keys are collected before any
 * removal, since removing during an indexed walk reshuffles the iteration.
 */
const evictOtherScopes = (storage: Storage, key: string): boolean => {
	const doomed: string[] = [];
	for (let index = 0; index < storage.length; index++) {
		const candidate = storage.key(index);
		if (candidate === null || candidate === key) continue;
		if (candidate.startsWith(HISTORY_KEY_PREFIX)) doomed.push(candidate);
	}
	for (const candidate of doomed) storage.removeItem(candidate);
	return doomed.length > 0;
};

type Persisted = { entries: HistoryEntry[]; persisted: boolean };

/**
 * The quota ladder. A full origin must never cost the reader the run they
 * just made, so this gives up the disk copy before it gives up the entry:
 * other connectors first, then halve, then stop — and the caller still gets
 * the full in-memory list back to render.
 */
const persist = (
	storage: Storage,
	key: string,
	entries: HistoryEntry[],
): Persisted => {
	let candidate = entries;
	let evicted = false;
	for (;;) {
		try {
			storage.setItem(key, JSON.stringify(candidate));
			return { entries: candidate, persisted: true };
		} catch {
			if (!evicted) {
				evicted = true;
				if (evictOtherScopes(storage, key)) continue;
			}
			if (candidate.length <= 1) break;
			candidate = candidate.slice(0, Math.floor(candidate.length / 2));
		}
	}
	try {
		// A half-written key is worse than none: the next load would parse a
		// trail that no longer matches what the session shows.
		storage.removeItem(key);
	} catch {
		// Nothing further to try; the in-memory list is still correct.
	}
	return { entries, persisted: false };
};

export const createHistoryStore = (input: {
	storage: Storage;
	scope: string;
}): HistoryStore => {
	const key = historyKey(input.scope);
	// Capped on load as well as on write: a payload from a build with larger
	// caps must not paint an unbounded list.
	let entries = capHistory(parseHistory(readRaw(input.storage, key)));
	let persisted = true;

	const commit = (next: HistoryEntry[]): HistoryEntry[] => {
		const outcome = persist(input.storage, key, next);
		entries = outcome.entries;
		persisted = outcome.persisted;
		return entries;
	};

	return {
		list: () => entries,
		record: (entry) => commit(recordEntry(entries, entry)),
		remove: (id) => commit(entries.filter((entry) => entry.id !== id)),
		clear: () => commit([]),
		persisted: () => persisted,
	};
};
```

- [x] **Step 4: Run the tests**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests/sql-history.test.ts`
Expected: `Tests  18 passed (18)` — 11 in `query history storage`, 2 in
`historyEntryFromRun`, 4 in `history labels`, 1 in `parseHistory`.

- [x] **Step 5: Commit**

```bash
git add packages/studio/ui/src/routes/database/console/history.ts packages/studio/ui/tests/sql-history.test.ts
git commit -m "feat(studio): sql console run history, per connector, in localStorage"
```

---

### Task 11: Saved queries and the console's palette entries

**Files:**

- Create: `packages/studio/ui/src/routes/database/console/saved.ts`
- Create: `packages/studio/ui/src/routes/database/console/pickers.tsx`
- Create: `packages/studio/ui/src/routes/database/console/pickers.css`
- Modify: `packages/studio/ui/src/routes/database/console/index.tsx` — exactly
  one line: the literal comment
  `{/* Tasks 10-12 mount the history and saved-query pickers here. */}`
  inside `<header className="sql-console__bar">` becomes the `<ConsolePickers>`
  element in Step 6. Nothing else in that file is touched; it belongs to the
  editor slice.
- Test: `packages/studio/ui/tests/sql-saved.test.ts`

Not touched: `shell/command-palette.tsx` and `shell/action-registry.tsx` — the
palette already exists and this task contributes to it through
`useRegisterActions`, which is what that registry is for. No new CSS goes into
`ui/src/styles/studio.css`; the pickers reuse the palette's classes from there
and add only their own two rules in a colocated file, the
`components/cell-value.css` idiom.

**Interfaces:**

- Consumes, from Task 10
  (`packages/studio/ui/src/routes/database/console/history.ts`):
  `createHistoryStore({ storage, scope }) => HistoryStore`,
  `historyEntryFromRun(outcome: RunOutcome) => HistoryEntry`,
  `queryLabel(sql: string) => string`,
  `historyMeta(entry: HistoryEntry) => string`,
  `matchesNeedle(haystack: string, needle: string) => boolean`,
  and the types `HistoryEntry` / `HistoryStore`.
- Consumes, from the editor slice
  (`packages/studio/ui/src/routes/database/console/draft.ts`):
  `consoleScopeKey(handshake: Handshake) => string`.
- Consumes, existing at HEAD: `useConnection()` →
  `{ client, handshake }` (`ui/src/shell/connection.tsx:16-22`);
  `useRegisterActions(actions: StudioAction[])` and the `StudioAction` type
  (`ui/src/shell/action-registry.tsx:18-26, :92-95`);
  `DatabaseLaneError` with its `.code`
  (`ui/src/lib/database-client.ts:38-48`);
  `Dialog` / `DialogContent` / `DialogTitle` from `@senly/ui/dialog` and
  `Button` from `@senly/ui/button`.
- Produces:

```ts
// saved.ts
export const SAVED_MAX_ENTRIES = 200;
export const SAVED_NAME_MAX_CHARS = 80;
export const SAVED_KEY_PREFIX = "senly-studio.sql-saved.";

export const savedKey: (scope: string) => string;
export type SavedQuery = {
	id: string;
	name: string;
	sql: string;
	createdAt: number;
	updatedAt: number;
};
export const savedQuerySchema: z.ZodType<SavedQuery>;
export const parseSaved: (raw: string | null) => SavedQuery[];
export const normalizeName: (name: string) => string;
export type SaveResult = {
	list: SavedQuery[];
	saved: SavedQuery | null;
	/** Why nothing was saved; `null` when it was. */
	refused: "full" | "unwritable" | null;
};
export const upsertSaved: (
	list: SavedQuery[],
	input: { id: string; name: string; sql: string; at: number },
) => SaveResult;
export type SavedStore = {
	list(): SavedQuery[];
	save(input: {
		id: string;
		name: string;
		sql: string;
		at: number;
	}): SaveResult;
	remove(id: string): SavedQuery[];
};
export const createSavedStore: (input: {
	storage: Storage;
	scope: string;
}) => SavedStore;
```

```tsx
// pickers.tsx — the only component this slice mounts
export const ConsolePickers: (props: {
	sql: string;
	onLoad: (next: string) => void;
	runner: UseMutationResult<QueryResult, Error, QueryRequest>;
}) => ReactElement;
```

`runner` is the stock `useMutation` result the console page already holds, and
it is here because history has to see a _settled_ run: `runner.variables.runId`
is new for every submission, so the recording effect can fire exactly once per
run without the page keeping a `lastSubmitted` of its own.

Palette entries this task contributes, group `SQL console`:

| id                | label            | hotkey        |
| ----------------- | ---------------- | ------------- |
| `console.history` | Query history    | `Mod+Shift+H` |
| `console.saved`   | Saved queries    | `Mod+Shift+O` |
| `console.save`    | Save this query… | `Mod+S`       |

None collides with an existing binding: the shell holds `Mod+K`,
`Mod+Shift+L`, `Mod+Shift+R` and `Alt+1`…`Alt+9`
(`ui/src/shell/root-layout.tsx:67-81`). All three are registered by a
component mounted on the console page, so they exist only at
`/database/console` and vanish when the reader navigates away.

---

- [x] **Step 1: Write the failing test**

Create `packages/studio/ui/tests/sql-saved.test.ts`. `pickers.tsx` is not
tested here and gets no DOM harness: this repo proves UI logic through pure
helpers and verifies the surface in a browser (Task 12, Steps 8-10).

```ts
import { describe, expect, it } from "vitest";

import {
	createSavedStore,
	normalizeName,
	savedKey,
	SAVED_MAX_ENTRIES,
	upsertSaved,
} from "../src/routes/database/console/saved";
import type { SavedQuery } from "../src/routes/database/console/saved";

type FakeStorage = Storage & { limit: number };

const fakeStorage = (): FakeStorage => {
	const entries = new Map<string, string>();
	const storage = {
		limit: Number.POSITIVE_INFINITY,
		get length() {
			return entries.size;
		},
		clear: () => entries.clear(),
		getItem: (key: string) => entries.get(key) ?? null,
		key: (index: number) => Array.from(entries.keys())[index] ?? null,
		removeItem: (key: string) => {
			entries.delete(key);
		},
		setItem: (key: string, value: string) => {
			let used = value.length;
			for (const [name, held] of entries) {
				if (name !== key) used += held.length;
			}
			if (used > storage.limit) {
				throw new DOMException("quota", "QuotaExceededError");
			}
			entries.set(key, value);
		},
	};
	return storage;
};

const SCOPE = "development:senly-fixture";
const OTHER = "development:other-app";

const saved = (over: Partial<SavedQuery> = {}): SavedQuery => ({
	id: "q-1",
	name: "Recent customers",
	sql: "select * from customers order by created_at desc limit 20",
	createdAt: 1_757_000_000_000,
	updatedAt: 1_757_000_000_000,
	...over,
});

describe("saved queries", () => {
	it("saves a query and finds it after a reload", () => {
		const storage = fakeStorage();
		createSavedStore({ storage, scope: SCOPE }).save({
			id: "q-1",
			name: "Recent customers",
			sql: "select 1",
			at: 1_757_000_000_000,
		});

		const reloaded = createSavedStore({ storage, scope: SCOPE }).list();

		expect(reloaded).toHaveLength(1);
		expect(reloaded[0]).toMatchObject({
			id: "q-1",
			name: "Recent customers",
			sql: "select 1",
		});
	});

	it("updates the sql and the timestamp when the same name is saved again", () => {
		const store = createSavedStore({ storage: fakeStorage(), scope: SCOPE });
		store.save({ id: "q-1", name: "Totals", sql: "select 1", at: 1_000 });

		const result = store.save({
			id: "q-2",
			name: "Totals",
			sql: "select 2",
			at: 2_000,
		});

		expect(result.refused).toBeNull();
		expect(result.list).toHaveLength(1);
		// The identity and the creation date belong to the first save.
		expect(result.list[0]).toMatchObject({
			id: "q-1",
			sql: "select 2",
			createdAt: 1_000,
			updatedAt: 2_000,
		});
	});

	it("treats names that differ only in case and spacing as the same name", () => {
		expect(normalizeName("  Monthly   Totals ")).toBe("Monthly Totals");

		const store = createSavedStore({ storage: fakeStorage(), scope: SCOPE });
		store.save({ id: "q-1", name: "Monthly Totals", sql: "select 1", at: 1 });
		const result = store.save({
			id: "q-2",
			name: "  monthly   totals ",
			sql: "select 2",
			at: 2,
		});

		expect(result.list).toHaveLength(1);
		expect(result.list[0]?.sql).toBe("select 2");
		// The stored name keeps the first save's capitalisation, collapsed.
		expect(result.list[0]?.name).toBe("Monthly Totals");
	});

	it("refuses a new name once the cap is reached, and keeps every saved query", () => {
		const full = Array.from({ length: SAVED_MAX_ENTRIES }, (_, index) =>
			saved({ id: `q-${index}`, name: `Query ${index}`, updatedAt: index }),
		);

		const result = upsertSaved(full, {
			id: "new",
			name: "One more",
			sql: "select 1",
			at: 9_999,
		});

		// Authored work is never evicted to make room for authored work.
		expect(result.refused).toBe("full");
		expect(result.saved).toBeNull();
		expect(result.list).toHaveLength(SAVED_MAX_ENTRIES);
		expect(result.list.some((row) => row.name === "One more")).toBe(false);
	});

	it("still updates an existing query when the store is full", () => {
		const full = Array.from({ length: SAVED_MAX_ENTRIES }, (_, index) =>
			saved({ id: `q-${index}`, name: `Query ${index}`, updatedAt: index }),
		);

		const result = upsertSaved(full, {
			id: "ignored",
			name: "Query 3",
			sql: "select 42",
			at: 9_999,
		});

		expect(result.refused).toBeNull();
		expect(result.list[0]).toMatchObject({ id: "q-3", sql: "select 42" });
	});

	it("reports an unwritable store instead of pretending it saved", () => {
		const storage = fakeStorage();
		storage.limit = 0;
		const store = createSavedStore({ storage, scope: SCOPE });

		const result = store.save({
			id: "q-1",
			name: "Totals",
			sql: "select 1",
			at: 1,
		});

		expect(result.refused).toBe("unwritable");
		// Still listed for this session, so the reader's work is on screen.
		expect(store.list()).toHaveLength(1);
		expect(storage.getItem(savedKey(SCOPE))).toBeNull();
	});

	it("drops only the entries a corrupt payload ruined", () => {
		const storage = fakeStorage();
		storage.setItem(
			savedKey(SCOPE),
			JSON.stringify([saved({ id: "good" }), { name: 12 }, null]),
		);

		expect(
			createSavedStore({ storage, scope: SCOPE })
				.list()
				.map((row) => row.id),
		).toEqual(["good"]);
	});

	it("keeps two connectors' saved queries apart", () => {
		const storage = fakeStorage();
		createSavedStore({ storage, scope: SCOPE }).save({
			id: "mine",
			name: "Mine",
			sql: "select 1",
			at: 1,
		});
		createSavedStore({ storage, scope: OTHER }).save({
			id: "theirs",
			name: "Theirs",
			sql: "select 2",
			at: 2,
		});

		expect(
			createSavedStore({ storage, scope: SCOPE })
				.list()
				.map((row) => row.id),
		).toEqual(["mine"]);
	});

	it("removes a saved query by id", () => {
		const storage = fakeStorage();
		const store = createSavedStore({ storage, scope: SCOPE });
		store.save({ id: "a", name: "A", sql: "select 1", at: 1 });
		store.save({ id: "b", name: "B", sql: "select 2", at: 2 });

		expect(store.remove("a").map((row) => row.id)).toEqual(["b"]);
		expect(createSavedStore({ storage, scope: SCOPE }).list()).toHaveLength(1);
	});

	it("orders the list by most recently updated", () => {
		const store = createSavedStore({ storage: fakeStorage(), scope: SCOPE });
		store.save({ id: "a", name: "A", sql: "select 1", at: 10 });
		store.save({ id: "b", name: "B", sql: "select 2", at: 20 });
		const result = store.save({ id: "c", name: "A", sql: "select 3", at: 30 });

		expect(result.list.map((row) => row.id)).toEqual(["a", "b"]);
	});
});
```

- [x] **Step 2: Run it and watch it fail**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests/sql-saved.test.ts`
Expected: FAIL at collection with
`Failed to resolve import "../src/routes/database/console/saved" from "ui/tests/sql-saved.test.ts"`.

- [x] **Step 3: Implement the store**

Create `packages/studio/ui/src/routes/database/console/saved.ts`:

```ts
import * as z from "zod";

/**
 * Queries the reader named and meant to keep.
 *
 * Deliberately four fields. data-peek's `SavedQuery` carries folders, tags,
 * pins, usage counts, `lastUsedAt`, descriptions and a per-connection default,
 * plus a separate snippet type with template placeholders. All cut: hierarchy
 * and a second taxonomy over a list that fits on one screen, an ordering
 * `updatedAt` already gives, telemetry nothing reads, and a template language
 * that is a feature rather than a field. Name, SQL, and when — that is what a
 * picker needs to find a query again.
 *
 * Scoped per connector like history, for the reason that makes them useful:
 * a saved query names *this* app's tables.
 */
export const SAVED_MAX_ENTRIES = 200;
export const SAVED_NAME_MAX_CHARS = 80;
export const SAVED_KEY_PREFIX = "senly-studio.sql-saved.";

export const savedKey = (scope: string): string =>
	`${SAVED_KEY_PREFIX}${scope}`;

export const savedQuerySchema = z.object({
	id: z.string().min(1),
	name: z.string().min(1).max(SAVED_NAME_MAX_CHARS),
	sql: z.string().min(1),
	createdAt: z.number().int().nonnegative(),
	updatedAt: z.number().int().nonnegative(),
});

export type SavedQuery = z.infer<typeof savedQuerySchema>;

export const parseSaved = (raw: string | null): SavedQuery[] => {
	if (raw === null) return [];
	const decoded = ((): unknown => {
		try {
			return JSON.parse(raw);
		} catch {
			return null;
		}
	})();
	const rows = z.array(z.unknown()).safeParse(decoded);
	if (!rows.success) return [];
	return rows.data.flatMap((row) => {
		const parsed = savedQuerySchema.safeParse(row);
		return parsed.success ? [parsed.data] : [];
	});
};

/** Two names that read the same are the same name. */
export const normalizeName = (name: string): string =>
	name.replace(/\s+/g, " ").trim();

export type SaveResult = {
	list: SavedQuery[];
	saved: SavedQuery | null;
	/** Why nothing was saved; `null` when it was. */
	refused: "full" | "unwritable" | null;
};

const byNewest = (left: SavedQuery, right: SavedQuery): number =>
	right.updatedAt - left.updatedAt;

/**
 * Saving over an existing name updates it; a new name is refused once the
 * store is full. History evicts because its oldest rows are its least
 * valuable; a saved query is the reader's own work, and deleting authored
 * work to make room for authored work is not a trade a tool gets to make.
 */
export const upsertSaved = (
	list: SavedQuery[],
	input: { id: string; name: string; sql: string; at: number },
): SaveResult => {
	const name = normalizeName(input.name);
	const needle = name.toLowerCase();
	const existing = list.find((row) => row.name.toLowerCase() === needle);

	if (existing === undefined) {
		if (list.length >= SAVED_MAX_ENTRIES) {
			return { list, saved: null, refused: "full" };
		}
		const created: SavedQuery = {
			id: input.id,
			name,
			sql: input.sql,
			createdAt: input.at,
			updatedAt: input.at,
		};
		return {
			list: [created, ...list].sort(byNewest),
			saved: created,
			refused: null,
		};
	}

	// The identity, the creation date and the first save's capitalisation
	// belong to the entry that already exists; only the body and the clock move.
	const updated: SavedQuery = {
		...existing,
		sql: input.sql,
		updatedAt: input.at,
	};
	return {
		list: list
			.map((row) => (row.id === existing.id ? updated : row))
			.sort(byNewest),
		saved: updated,
		refused: null,
	};
};

// Filtering lives in the picker dialog, over the rows it was handed; there is
// no second matcher here for a store that has no opinion about search.

export type SavedStore = {
	list(): SavedQuery[];
	save(input: {
		id: string;
		name: string;
		sql: string;
		at: number;
	}): SaveResult;
	remove(id: string): SavedQuery[];
};

const readRaw = (storage: Storage, key: string): string | null => {
	try {
		return storage.getItem(key);
	} catch {
		return null;
	}
};

/**
 * No quota ladder here, and no cross-scope eviction: there is nothing this
 * store may throw away on its own. A write that will not land is reported as
 * `unwritable` and the entry stays in memory, so the reader can copy their
 * query out rather than discover later that it was never there.
 */
const write = (storage: Storage, key: string, list: SavedQuery[]): boolean => {
	try {
		storage.setItem(key, JSON.stringify(list));
		return true;
	} catch {
		return false;
	}
};

export const createSavedStore = (input: {
	storage: Storage;
	scope: string;
}): SavedStore => {
	const key = savedKey(input.scope);
	let list = parseSaved(readRaw(input.storage, key)).sort(byNewest);

	return {
		list: () => list,
		save: (entry) => {
			const result = upsertSaved(list, entry);
			if (result.refused !== null) return result;
			list = result.list;
			return write(input.storage, key, list)
				? result
				: { ...result, refused: "unwritable" };
		},
		remove: (id) => {
			list = list.filter((row) => row.id !== id);
			write(input.storage, key, list);
			return list;
		},
	};
};
```

- [x] **Step 4: Run the store tests**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests/sql-saved.test.ts`
Expected: `Tests  10 passed (10)`.

- [x] **Step 5: The pickers and the palette entries**

Create `packages/studio/ui/src/routes/database/console/pickers.tsx`:

```tsx
import { Button } from "@senly/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@senly/ui/dialog";
import type { UseMutationResult } from "@tanstack/react-query";
import type { RawHotkey } from "@tanstack/react-hotkeys";
import {
	useCallback,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import type { ReactElement } from "react";

import type {
	QueryRequest,
	QueryResult,
} from "../../../../../src/lanes/database/contract";
import { DatabaseLaneError } from "../../../lib/database-client";
import { useRegisterActions } from "../../../shell/action-registry";
import type { StudioAction } from "../../../shell/action-registry";
import { useConnection } from "../../../shell/connection";
import { consoleScopeKey } from "./draft";
import {
	createHistoryStore,
	historyEntryFromRun,
	historyMeta,
	matchesNeedle,
	queryLabel,
} from "./history";
import type { HistoryEntry } from "./history";
import { createSavedStore, SAVED_NAME_MAX_CHARS } from "./saved";
import type { SavedQuery } from "./saved";

import "./pickers.css";

/**
 * The console's two pickers and the three palette entries that reach them.
 *
 * They are dialogs rather than palette actions because a run trail is data,
 * not commands: fifty history rows contributed to the ⌘K palette would drown
 * the commands it exists to list. They borrow the palette's own markup and
 * classes so the two surfaces drive identically — same filter box, same
 * roving listbox, same Enter.
 */

const HISTORY_HOTKEY: RawHotkey = { key: "H", mod: true, shift: true };
const SAVED_HOTKEY: RawHotkey = { key: "O", mod: true, shift: true };
const SAVE_HOTKEY: RawHotkey = { key: "S", mod: true };

type PickerRow = { id: string; label: string; meta: string; sql: string };

const historyRows = (entries: HistoryEntry[]): PickerRow[] =>
	entries.map((entry) => ({
		id: entry.id,
		label: queryLabel(entry.sql),
		meta: `${new Date(entry.at).toLocaleTimeString()} · ${historyMeta(entry)}`,
		sql: entry.sql,
	}));

const savedRows = (queries: SavedQuery[]): PickerRow[] =>
	queries.map((query) => ({
		id: query.id,
		label: query.name,
		meta: queryLabel(query.sql),
		sql: query.sql,
	}));

/**
 * One list surface for both pickers. `Mod+Backspace` on the highlighted row
 * removes it: the whole console is keyboard-first, and a trash icon inside a
 * row button is not markup that exists.
 */
const PickerDialog = ({
	open,
	title,
	placeholder,
	empty,
	rows,
	note,
	onOpenChange,
	onChoose,
	onRemove,
}: {
	open: boolean;
	title: string;
	placeholder: string;
	empty: string;
	rows: PickerRow[];
	note: string | null;
	onOpenChange: (open: boolean) => void;
	onChoose: (row: PickerRow) => void;
	onRemove: (row: PickerRow) => void;
}) => {
	const [needle, setNeedle] = useState("");
	const [activeIndex, setActiveIndex] = useState(0);
	const listId = useId();
	const inputRef = useRef<HTMLInputElement>(null);
	// The dialog owns the filter box, so it owns the filtering: the parent
	// hands over every row and never re-renders on a keystroke.
	const visible = rows.filter((row) =>
		matchesNeedle(`${row.label}\n${row.sql}`, needle),
	);
	const active = visible[Math.min(activeIndex, visible.length - 1)];

	useEffect(() => {
		if (!open) return;
		setNeedle("");
		setActiveIndex(0);
		inputRef.current?.focus();
	}, [open]);

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="studio-palette" showClose={false}>
				<DialogTitle className="studio-visually-hidden">{title}</DialogTitle>
				<input
					ref={inputRef}
					className="studio-palette__input"
					placeholder={placeholder}
					value={needle}
					aria-label={placeholder}
					aria-controls={listId}
					aria-activedescendant={
						active === undefined ? undefined : `${listId}-${active.id}`
					}
					onChange={(event) => {
						setNeedle(event.target.value);
						setActiveIndex(0);
					}}
					onKeyDown={(event) => {
						if (event.key === "ArrowDown") {
							event.preventDefault();
							setActiveIndex((index) =>
								visible.length === 0 ? 0 : (index + 1) % visible.length,
							);
						} else if (event.key === "ArrowUp") {
							event.preventDefault();
							setActiveIndex((index) =>
								visible.length === 0
									? 0
									: (index - 1 + visible.length) % visible.length,
							);
						} else if (event.key === "Enter") {
							event.preventDefault();
							if (active === undefined) return;
							onOpenChange(false);
							onChoose(active);
						} else if (
							event.key === "Backspace" &&
							(event.metaKey || event.ctrlKey)
						) {
							event.preventDefault();
							if (active !== undefined) onRemove(active);
						}
					}}
				/>
				<div className="studio-palette__list" id={listId} role="listbox">
					{visible.length === 0 ? (
						<p className="studio-palette__empty">{empty}</p>
					) : (
						visible.map((row) => (
							<button
								type="button"
								key={row.id}
								id={`${listId}-${row.id}`}
								role="option"
								aria-selected={row.id === active?.id}
								data-active={row.id === active?.id ? "true" : undefined}
								className="studio-palette__item studio-picker__row"
								onMouseMove={() => setActiveIndex(visible.indexOf(row))}
								onClick={() => {
									onOpenChange(false);
									onChoose(row);
								}}
							>
								<span className="studio-picker__label">{row.label}</span>
								<span className="studio-picker__meta">{row.meta}</span>
							</button>
						))
					)}
				</div>
				<p className="studio-picker__hint">
					{note ?? "Enter loads it into the editor · ⌘⌫ removes it"}
				</p>
			</DialogContent>
		</Dialog>
	);
};

const SaveDialog = ({
	open,
	suggestion,
	note,
	onOpenChange,
	onSave,
}: {
	open: boolean;
	suggestion: string;
	note: string | null;
	onOpenChange: (open: boolean) => void;
	onSave: (name: string) => void;
}) => {
	const [name, setName] = useState(suggestion);

	useEffect(() => {
		if (open) setName(suggestion);
	}, [open, suggestion]);

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="studio-palette" showClose={false}>
				<DialogTitle className="studio-visually-hidden">
					Save this query
				</DialogTitle>
				<input
					className="studio-palette__input"
					placeholder="Name this query"
					aria-label="Name this query"
					maxLength={SAVED_NAME_MAX_CHARS}
					value={name}
					autoFocus
					onChange={(event) => setName(event.target.value)}
					onKeyDown={(event) => {
						if (event.key !== "Enter") return;
						event.preventDefault();
						if (name.trim() !== "") onSave(name);
					}}
				/>
				<p className="studio-picker__hint">
					{note ?? "A name already in use updates that query."}
				</p>
				<div className="studio-picker__actions">
					<Button
						variant="outline"
						size="sm"
						onClick={() => onOpenChange(false)}
					>
						Cancel
					</Button>
					<Button
						size="sm"
						disabled={name.trim() === ""}
						onClick={() => onSave(name)}
					>
						Save query
					</Button>
				</div>
			</DialogContent>
		</Dialog>
	);
};

export const ConsolePickers = ({
	sql,
	onLoad,
	runner,
}: {
	sql: string;
	onLoad: (next: string) => void;
	runner: UseMutationResult<QueryResult, Error, QueryRequest>;
}): ReactElement => {
	const { handshake } = useConnection();
	const scope = consoleScopeKey(handshake);

	const historyStore = useMemo(
		() => createHistoryStore({ storage: window.localStorage, scope }),
		[scope],
	);
	const savedStore = useMemo(
		() => createSavedStore({ storage: window.localStorage, scope }),
		[scope],
	);

	const [entries, setEntries] = useState<HistoryEntry[]>(() =>
		historyStore.list(),
	);
	const [queries, setQueries] = useState<SavedQuery[]>(() => savedStore.list());
	const [open, setOpen] = useState<"history" | "saved" | "save" | null>(null);
	const [saveNote, setSaveNote] = useState<string | null>(null);

	useEffect(() => {
		setEntries(historyStore.list());
		setQueries(savedStore.list());
	}, [historyStore, savedStore]);

	// Record once per run. `variables.runId` is new for every submission, so a
	// re-render after the mutation settled cannot record the same run twice.
	const recordedRef = useRef("");
	const { data, error, status, submittedAt, variables } = runner;
	useEffect(() => {
		if (status !== "success" && status !== "error") return;
		if (variables === undefined) return;
		if (recordedRef.current === variables.runId) return;
		recordedRef.current = variables.runId;
		setEntries(
			historyStore.record(
				historyEntryFromRun({
					id: variables.runId,
					sql: variables.sql,
					at: submittedAt,
					elapsedMs: Math.max(0, Date.now() - submittedAt),
					result: status === "success" ? data : null,
					errorCode: error instanceof DatabaseLaneError ? error.code : null,
				}),
			),
		);
	}, [status, variables, data, error, submittedAt, historyStore]);

	const save = useCallback(
		(name: string) => {
			const result = savedStore.save({
				id: crypto.randomUUID(),
				name,
				sql,
				at: Date.now(),
			});
			setQueries(result.list);
			if (result.refused === "full") {
				setSaveNote(
					"Saved queries are full. Delete one before saving another.",
				);
				return;
			}
			if (result.refused === "unwritable") {
				setSaveNote(
					"This browser refused to store it. It is listed for this session only — copy it somewhere before you close the tab.",
				);
				return;
			}
			setSaveNote(null);
			setOpen(null);
		},
		[savedStore, sql],
	);

	const actions = useMemo<StudioAction[]>(
		() => [
			{
				id: "console.history",
				label: "Query history",
				group: "SQL console",
				hotkey: HISTORY_HOTKEY,
				keywords: ["history", "recent", "runs", "sql"],
				run: () => setOpen("history"),
			},
			{
				id: "console.saved",
				label: "Saved queries",
				group: "SQL console",
				hotkey: SAVED_HOTKEY,
				keywords: ["saved", "bookmark", "sql"],
				run: () => setOpen("saved"),
			},
			{
				id: "console.save",
				label: "Save this query…",
				group: "SQL console",
				hotkey: SAVE_HOTKEY,
				keywords: ["save", "bookmark", "sql"],
				run: () => {
					setSaveNote(null);
					setOpen("save");
				},
			},
		],
		[],
	);
	useRegisterActions(actions);

	const history = historyRows(entries);
	const saved = savedRows(queries);

	return (
		<>
			<Button variant="ghost" size="sm" onClick={() => setOpen("history")}>
				History
			</Button>
			<Button variant="ghost" size="sm" onClick={() => setOpen("saved")}>
				Saved
			</Button>
			<PickerDialog
				open={open === "history"}
				title="Query history"
				placeholder="Search this connector's runs…"
				empty="Nothing has run here yet."
				rows={history}
				note={
					historyStore.persisted()
						? null
						: "This browser is refusing to store history, so this list ends with the tab."
				}
				onOpenChange={(next) => setOpen(next ? "history" : null)}
				onChoose={(row) => onLoad(row.sql)}
				onRemove={(row) => setEntries(historyStore.remove(row.id))}
			/>
			<PickerDialog
				open={open === "saved"}
				title="Saved queries"
				placeholder="Search saved queries…"
				empty="No saved queries yet. ⌘S saves the editor's contents."
				rows={saved}
				note={null}
				onOpenChange={(next) => setOpen(next ? "saved" : null)}
				onChoose={(row) => onLoad(row.sql)}
				onRemove={(row) => setQueries(savedStore.remove(row.id))}
			/>
			<SaveDialog
				open={open === "save"}
				suggestion={queryLabel(sql).slice(0, 40)}
				note={saveNote}
				onOpenChange={(next) => setOpen(next ? "save" : null)}
				onSave={save}
			/>
		</>
	);
};
```

The picker's filter box drives `PickerDialog`'s own `needle` state; the two
`historyRows` / `savedRows` calls above are the unfiltered lists the dialog
then filters as the reader types, which is why `needle` starts empty here.

Create `packages/studio/ui/src/routes/database/console/pickers.css`:

```css
/*
 * The pickers borrow the command palette's shell (`.studio-palette*` in
 * styles/studio.css) so the two surfaces drive identically. Only the row's
 * two-line shape and the hint strip are new.
 */
.studio-picker__row {
	flex-direction: column;
	align-items: flex-start;
	gap: 2px;
}

.studio-picker__label {
	font-family: var(--senly-font-mono, ui-monospace, monospace);
	font-size: var(--senly-text-sm, 0.75rem);
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
	max-width: 100%;
}

.studio-picker__meta {
	color: var(--senly-color-muted-foreground, #5f5f6f);
	font-size: var(--senly-text-sm, 0.75rem);
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
	max-width: 100%;
}

.studio-picker__hint {
	margin: 0;
	padding: 8px 16px;
	border-top: 1px solid var(--senly-color-border, rgb(19 19 22 / 8%));
	color: var(--senly-color-muted-foreground, #5f5f6f);
	font-size: var(--senly-text-sm, 0.75rem);
}

.studio-picker__actions {
	display: flex;
	justify-content: flex-end;
	gap: 8px;
	padding: 12px 16px;
}
```

- [x] **Step 6: Mount them on the console page**

In `packages/studio/ui/src/routes/database/console/index.tsx`, inside
`<header className="sql-console__bar">`, replace the single line

```tsx
{
	/* Tasks 10-12 mount the history and saved-query pickers here. */
}
```

with

```tsx
<ConsolePickers sql={sql} onLoad={setSql} runner={runner} />
```

and add the import beside the file's other `./` imports:

```tsx
import { ConsolePickers } from "./pickers";
```

`sql`, `setSql` and `runner` are the page's existing symbols — `const { sql,
setSql } = useSqlDraft(scope)` and `const runner = useRunQuery(client)`. No
other line of that file changes.

- [x] **Step 7: Run the studio tests and commit**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests`
Expected: every suite passes, including the 18 cases from Task 10 and the 10
added here. `pickers.tsx` has no unit test and gets no DOM harness: it is
verified in the browser in Task 12, Steps 8-10.

```bash
git add packages/studio/ui/src/routes/database/console/saved.ts packages/studio/ui/src/routes/database/console/pickers.tsx packages/studio/ui/src/routes/database/console/pickers.css packages/studio/ui/src/routes/database/console/index.tsx packages/studio/ui/tests/sql-saved.test.ts
git commit -m "feat(studio): saved queries and keyboard pickers for the sql console"
```

---

### Task 12: Verification and the documentation this phase owes

**Files:**

- Modify: `docs/superpowers/specs/2026-09-08-senly-studio-design.md` (the
  `### SQL console & database explorer` As-built block, ~lines 668-670; the
  phase table's Phase 8 row, line 1047; the `As built (2026-09-12)` paragraph
  at lines 1062-1080)
- Modify: `docs/superpowers/plans/2026-09-11-studio-code-colour.md` (the
  Global Constraints list, line 17)

Steps 1-11 create nothing: they run the thing.

**Interfaces:**

- Consumes: every symbol the eleven tasks before this one produced. Nothing
  downstream consumes this task.

---

- [x] **Step 1: The static gates**

From the repo root:

```bash
bun run check-types
bunx oxlint
bunx oxfmt --check
```

Expected: `check-types` clean across every package; `oxlint` reports
`Found 0 warnings and 0 errors` — including the vendored `anti-slop` plugin's
nine rules, which run **at error** in the pre-commit hook
(`.husky/pre-commit` is exactly `oxlint` then `oxfmt --check`); `oxfmt --check`
lists no files.

The four anti-slop rules this phase is most likely to trip, and what they
mean here: an `as` assertion without a `SAFETY:` comment (the statement
splitter and the EXPLAIN parser are the temptation — parse with zod instead),
`typeof` narrowing (parse at the I/O boundary, which is what
`parseExplainJson` and `parseHistory` are for), consecutive `.map().filter()`
(both stores use one `flatMap`), and `unknown`/`object` parameters. `Buffer`
is banned under `packages/**/src`; nothing in this phase needs bytes.

- [x] **Step 2: The full suite, with Docker actually reachable**

This machine's shell session predates the user's `docker` group membership
(`apps/studio-fixture/README.md:101-105`), so `docker` fails with "permission
denied" and every `describe.skipIf(integrationUnavailableReason() !== null)`
block quietly turns green without running. **A skipped suite is not a pass.**
Run the suite through `newgrp docker` with piped stdin, and keep the log:

```bash
cat > /tmp/senly-phase8-tests.sh <<'SH'
set -euo pipefail
docker info >/dev/null
cd /home/selemondev/Work/senly/packages/studio
bunx vitest run --config ../../vitest.config.ts tests --reporter=verbose 2>&1 \
  | tee /tmp/phase8-tests.log
SH
newgrp docker < /tmp/senly-phase8-tests.sh
```

Expected: the summary reads `Tests  N passed (N)` with **no `skipped` count at
all**. Then prove the gated blocks ran rather than trusting the absence:

```bash
grep -c 'real PostgreSQL' /tmp/phase8-tests.log
grep -i 'skipped\|↓' /tmp/phase8-tests.log
```

Expected: the first prints a number greater than 1 — the explorer's
`studio database lane (real PostgreSQL)` block plus the console's own
real-Postgres run block from the server slice, each listed with `✓` per case.
The second prints nothing. If it prints a `↓` line, the container did not come
up and this step has not passed: fix Docker access and run it again. Do not
proceed on a skipped suite.

- [x] **Step 3: Boot the fixture**

```bash
cd apps/studio-fixture
bun run up     # postgres on 127.0.0.1:55432, redis on 127.0.0.1:56379
bun run seed   # DDL once, then the deterministic rows
```

Expected: `seed` prints its per-table summary — `customers 40`, `products 8`,
`payment_intents 60`, `invoices 20`, ending `webhook_deliveries 50`. Those
numbers are the expected values several steps below assert against. If
`bun run up` fails on docker permissions, it is the same session quirk:
`newgrp docker < script.sh`, or a fresh login shell.

- [x] **Step 4: Start the connector and the UI from source**

Two terminals — the repo root, then `packages/studio`:

```bash
bunx senly-studio ./apps/studio-fixture/src/senly.ts --dev-ui
```

```bash
cd packages/studio && bun run dev:ui   # vite on 4400
```

Expected: the connector prints three lines, the third
`Dev UI pairing:    http://localhost:4400/#token=…&port=4983`. Open it.
Expected: the shell pairs and the sidebar names the fixture app. Navigate to
`http://localhost:4400/database/console`. Expected: the editor mounts with SQL
syntax colour (CodeMirror), a Run button, and the History and Saved buttons
this slice added.

- [x] **Step 5: A SELECT, and the trail it leaves**

Type and run with ⌘↵:

```sql
select id, email, created_at from customers order by created_at desc limit 10;
```

Expected: one result block, 10 rows, columns `id` / `email` / `created_at`,
timestamps as ISO strings, a timing readout in the results bar. Open the
history picker with **⌘⇧H**. Expected: one row whose label is the statement
collapsed onto one line and whose meta reads `10 rows · <n> ms` next to the
run's clock time. Press Escape.

- [x] **Step 6: Two statements, one run**

```sql
select count(*) from customers; select count(*) from products;
```

Expected: two result blocks in source order, the first `40`, the second `8`,
each with its own timing. History gains **one** entry (a run, not a
statement), whose meta reads `2 rows`.

- [x] **Step 7: A deliberate syntax error keeps the reader's work**

```sql
select * from custmoers;
```

Expected: an error panel naming the lane code `query_failed`, carrying
Postgres' **first line only** (`relation "custmoers" does not exist` — no
position block, no stack, no driver frames). The editor still holds the typed
text, character for character. The history entry for it reads
`query_failed · <n> ms`.

- [x] **Step 8: EXPLAIN ANALYZE as a tree**

```sql
explain (analyze, format json) select count(*) from customers where email like 'a%';
```

Expected: not a wall of text — a tree whose root row reads `Aggregate` with
planned and actual row counts and an actual-ms figure, and one expandable
child `Seq Scan on customers` carrying its `Filter:` line in the detail rows.
Collapse and expand the child with the keyboard. Then run it again as
`explain (analyze, buffers, format json) …`: expected, the same tree with
`Buffers:` lines added to the detail, proving the parser keeps unknown detail
lines rather than dropping them.

- [x] **Step 9: The row cap says so**

```sql
select i from generate_series(1, 900) as i;
```

Expected: exactly 500 rows in the grid (`QUERY_ROWS_MAX`), and copy in the
results bar saying the result was truncated at 500 — not a silently short
answer. The history entry reads `500 rows`.

- [x] **Step 10: Cancel a slow query, and prove the connection survived**

```sql
select pg_sleep(20);
```

Expected: the Run button becomes Cancel while it runs. Press Cancel. Within
about a second the run ends with the lane code `cancelled`; the browser's
network tab shows the `/api/studio/database/query` request answered **499**
and a `/api/studio/database/cancel` request answered **200**
`{"cancelled":true}`. Immediately run `select 1;`. Expected: `1`, instantly —
the pinned connection was released, not left mid-transaction.

- [x] **Step 11: The refusal, the export, and the reload**

Attempt a write:

```sql
update customers set last_name = 'REFUSED';
```

Expected: refused **before anything ran** — code `write_statement`, HTTP 403,
a message naming the statement kind and its index (statement 1), and no result
block at all. Prove nothing happened:

```sql
select count(*) from customers where last_name = 'REFUSED';
```

Expected: `0`.

Then run the Step 5 SELECT again and export it: press ⌘E, choose CSV.
Expected: a `.csv` download whose first line is `id,email,created_at`, whose
values are RFC 4180-quoted only where they need to be, and whose NULLs are
empty fields rather than the string `null`.

Now reload the page (F5). Expected: the editor still holds the draft, and
**⌘⇧H** still lists every run from this session — localStorage, no backend.
Pick the `generate_series` entry with the arrows and press Enter. Expected: it
loads into the editor, replacing the draft. Press **⌘S**, name it
`Nine hundred rows`, press Enter. Expected: the dialog closes. Press **⌘⇧O**.
Expected: one row, `Nine hundred rows`, with the statement as its meta line.
Press ⌘⌫ on it. Expected: it disappears from the list.

Finally press **⌘K**. Expected: a `SQL console` group with exactly three
entries — Query history, Saved queries, Save this query… — each showing its
shortcut. Navigate to `/database` and press ⌘K again. Expected: the group is
gone; registration is mount-scoped.

- [x] **Step 12: The trail outlives the connector, and does not bleed**

Stop the connector (Ctrl-C) and start it again. It rotates its token, so the
shell shows the unauthorized screen; re-pair from the new `Dev UI pairing:`
line.
Expected: **⌘⇧H** still lists every run from before the restart. This is the
whole reason the stores are keyed on `${environment}:${appName}` rather than
on `client.id` — the pairing is per-run, the app is not. Confirm the key
directly in the browser console:

```js
Object.keys(localStorage).filter((key) => key.startsWith("senly-studio.sql-"));
```

Expected: `senly-studio.sql-history.development:<appName>` and, if a query is
saved, `senly-studio.sql-saved.development:<appName>` — no port, no token
fragment in either name.

- [x] **Step 13: The console works on a read-only connector**

The console only reads, so `--read-only` must not disable it. Restart:

```bash
bunx senly-studio ./apps/studio-fixture/src/senly.ts --dev-ui --read-only
```

Re-pair and open the console. Expected: the settings popover shows the
`read-only` badge; the SELECT of Step 5, the EXPLAIN of Step 8 and the CSV
export of Step 11 all work unchanged; the `UPDATE` of Step 11 is still refused
with `write_statement` (403) — the console's own fence, which does not depend
on the connector's mode.

This is worth checking rather than assuming, because the domain lane's
read-only gate is method-based: `serveDomain` answers `read_only` to any
mutating method before reading the body
(`packages/studio/src/server/connector.ts:472-489`). That gate lives in
`serveDomain` only — `serveDatabase` has its own path — so a `POST` to the
database lane is not caught by it. Prove the server half directly:

```bash
curl -s -o /dev/stderr -w '%{http_code}\n' \
  -X POST http://127.0.0.1:4983/api/studio/database/query \
  -H "x-studio-token: <the token from the pairing line>" \
  -H 'content-type: application/json' \
  -d '{"sql":"select 1","runId":"curl-read-only-1"}'
```

Expected: `200` with a `statements` array — **not** `403 read_only`. If it
answers 403, the query route was wired behind the domain lane's mutating gate
and that is a bug in this phase, not an expected refusal.

- [x] **Step 14: What the journal recorded, and what it must not have**

```bash
tail -n 20 .senly/studio/rpc-audit.jsonl
```

Expected, one NDJSON line per request, each carrying
`"lane":"database"`, `"actor":"studio:dev"`, an ISO `at`, and:

- `"op":"database.query"`, `"method":"POST"`,
  `"path":"/api/studio/database/query"`, `"outcome":"ok"`, `"status":200` for
  each successful run;
- `"outcome":"error"` with `"status":400` for the syntax error, `403` for the
  refused `UPDATE`, and `499` for the cancelled `pg_sleep`;
- `"op":"database.cancel"`, `"status":200` for the cancel request itself.

The `op` needs no new wiring: `matchRpc` derives it from the pathname
(`connector.ts:210-214`).

Then the property that matters more than any of them — **no SQL and no data
ever reach this file**:

```bash
grep -ic 'pg_sleep\|custmoers\|generate_series\|select' .senly/studio/rpc-audit.jsonl
```

Expected: `0`. The journal records `url.pathname` only, deliberately
(`packages/studio/src/server/journal.ts:30-31`), and the console's SQL travels
in a POST body. If this prints anything but 0, something started logging
request bodies and that is a leak to fix before this phase lands.

- [x] **Step 15: The spec's As-built for the console**

In `docs/superpowers/specs/2026-09-08-senly-studio-design.md`, the read-half
As-built block ends with a bullet that this phase makes false (line 668-669):

```md
- **No writes.** The lane is read-only in both senses today: inline edits,
  the SQL console, and the write lane's confirmations are still ahead.
```

Replace that bullet with:

```md
- **No writes.** The lane is read-only in both senses: inline cell edits and
  the console's DML are still ahead, and the console's fence is Postgres'
  own, not a keyword blocklist.
```

and add, immediately after it, a second As-built block in the shape of the
first (bolded lead-in, one bullet per decision):

```md
**As built (2026-09-13) — the SQL console.**

- **One route, one transaction, one fence.** `POST /api/studio/database/query`
  takes `{ sql, runId, timeoutMs?, rowLimit? }` and answers a `QueryResult`
  of per-statement results; `POST /api/studio/database/cancel` takes
  `{ runId }`. Both are token- and origin-guarded like every other route, and
  both run through the same `begin read only` → `set local statement_timeout`
  → statement → `commit` unit the explorer's reads use. Read-only is enforced
  by Postgres, never by string matching.
- **Bounded three ways before anything runs**: `QUERY_SQL_MAX_CHARS` (100 000)
  on the document, `QUERY_STATEMENTS_MAX` (10) on the split, and
  `QUERY_ROWS_MAX` (500) on each statement's rows, with `truncated` saying so
  rather than a silently short answer. The timeout is the caller's up to
  `QUERY_TIMEOUT_MS_MAX` (30s), defaulting to 10s.
- **SELECT and EXPLAIN only, this phase.** A statement classified `write` is
  refused as `write_statement` (403) naming its kind and index, before the
  transaction opens. The spec's "DML with per-statement confirmation" is a
  named follow-up phase with its own spec, not a deferred detail of this one.
  The new codes are `too_many_statements` (400), `write_statement` (403) and
  `cancelled` (499).
- **The statement splitter is dialect-aware**, handling dollar-quoted strings,
  comments and routine bodies rather than splitting on `;` — lifted, with
  attribution, from data-peek's `sql-parser.ts` (MIT © 2024 Rohith Gilla).
- **EXPLAIN ANALYZE is a tree**, parsed from `FORMAT JSON` into
  `ExplainNode { label, costTotal, rowsPlanned, rowsActual, actualMs, detail,
children }`, with unrecognised plan lines kept as display detail rather than
  dropped.
- **CodeMirror 6, not Monaco.** The spec named Monaco (~line 588); the shell
  is a browser bundle that boots in under two seconds, and Monaco is ~3MB plus
  worker plumbing. CodeMirror 6 tree-shakes, brings a real SQL grammar, and
  takes schema-aware completion straight from the introspection snapshot. This
  overrides the "no syntax-highlighting dependency" rule in
  `docs/superpowers/plans/2026-09-11-studio-code-colour.md`, which is amended
  to record it.
- **History and saved queries are localStorage, no backend**, keyed on
  `${environment}:${appName}` from the handshake — _not_ on the pairing: the
  connector rotates its token every run and binds across 4983-4993, so a
  pairing-derived key would empty the trail on every restart. History caps at
  100 entries and 256KB of SQL, collapses consecutive identical runs, and
  gives up the disk copy before it gives up the run just made. Saved queries
  keep a name, the SQL and two timestamps — folders, tags, pins, usage counts
  and descriptions were all cut — and a full store refuses a new name rather
  than evicting authored work.
- **Three palette entries, no new palette.** The console contributes
  `Query history` (⌘⇧H), `Saved queries` (⌘⇧O) and `Save this query…` (⌘S) to
  the existing action registry, so the ⌘K palette lists them with their
  shortcuts and drops them when the console unmounts. The pickers themselves
  are dialogs that reuse the palette's markup, because a run trail is data,
  not commands.
- **Out of this phase, by name**: column statistics, watch mode, inline cell
  editing (it needs the write path), the EXPLAIN cost gate, ⌘⇧F formatting,
  and the "run in transaction" toggle.
```

- [x] **Step 16: The phase table and the running As-built**

In the same spec, line 1047 currently reads:

```md
| 8 | SQL console (timeouts, cost gate, history) | same |
```

Change the deliverable to name what actually shipped and what did not:

```md
| 8 | SQL console, read-only (timeouts, statement cap, EXPLAIN tree, history) — DML and cost gate deferred | same |
```

The column padding is cosmetic and need not be re-flowed. Then, in the
`**As built (2026-09-12).**` paragraph (lines 1062-1080), append one sentence
after the Phase 2 sentence:

```md
**Phase 8 then shipped read-only** (2026-09-13): one `POST …/database/query`
route behind the same read-only transaction the explorer uses, a dialect-aware
statement splitter, EXPLAIN ANALYZE as a tree, CodeMirror 6 in place of the
spec's Monaco, and localStorage history and saved queries keyed on the app
rather than the pairing. DML with per-statement confirmation, the EXPLAIN cost
gate, column statistics, watch mode and inline cell editing are not built and
are named in the console's own As-built block above.
```

- [x] **Step 17: Amend the code-colour plan's constraint**

`docs/superpowers/plans/2026-09-11-studio-code-colour.md:17` reads:

```md
- No syntax-highlighting dependency. JSON is the only grammar Studio prints, and it tokenizes in ~60 lines.
```

Replace it with the constraint plus the amendment, so an implementer reading
that plan later does not "restore" the rule:

```md
- No syntax-highlighting dependency. JSON is the only grammar Studio prints, and it tokenizes in ~60 lines.
  - **Amended 2026-09-13 by `docs/superpowers/plans/2026-09-12-studio-sql-console.md`.** The SQL console adds CodeMirror 6, so this rule now reads: no highlighting dependency _for printed values_. `json-tokens.ts` remains the only highlighter for cells, popovers and the reference — nothing there gains a dependency. The console is a different problem: it is an editor, not a printer, and it needs a real SQL grammar, bracket matching and schema-aware completion, none of which a ~90-line scanner can give. Monaco was rejected on the same premise this rule was written from — the shell boots in under two seconds and Monaco is ~3MB plus worker plumbing — and CodeMirror 6 tree-shakes to a fraction of it.
```

- [x] **Step 18: Commit the documentation**

```bash
git add docs/superpowers/specs/2026-09-08-senly-studio-design.md docs/superpowers/plans/2026-09-11-studio-code-colour.md
git commit -m "docs(studio): record the sql console as built and amend the code-colour rule"
```
