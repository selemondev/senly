# Studio SQL Console DML — Design

**Status:** Implemented (2026-09-14; As-built below)
**Parent spec:** `docs/superpowers/specs/2026-09-08-senly-studio-design.md` (§ SQL console & database explorer; its As-built block names this phase)

## Goal

The console stops refusing every write. `INSERT`, `UPDATE` and `DELETE`
(including `WITH … INSERT/UPDATE/DELETE`, `ON CONFLICT`, and `RETURNING`)
run — but only after the reader confirms the exact statements, one
confirmation covering the whole document, every write statement executing
in its own transaction with its own journal record, and a stale schema
refusing to write at all. This is the data-peek standard applied to Senly's
lane discipline: **preview before write, nothing implicit**.

## Non-goals

- **DDL stays refused.** `CREATE`, `ALTER`, `DROP`, `TRUNCATE`, `GRANT`,
  `CALL`, `SELECT … INTO`, locking reads — the existing `write_statement`
  refusal, unchanged, with its existing message. A database's shape is not
  a console decision.
- **No transaction toggle.** The parent spec's "run in transaction" toggle
  stays out: per-statement autocommit is the only write mode, and adding an
  explicit multi-statement transaction mode is a separate decision with its
  own failure modes (partial commit visibility, cancel semantics mid-commit).
- **No inline cell editing, watch mode, or column statistics.** Those remain
  named follow-ups; this phase touches the console's run path only.
- **No MySQL.** The lane is postgres-only today; DML inherits that.

## The two-step protocol

A document containing a DML-eligible statement is **never executed on the
first ask**. `POST /api/studio/database/query` with such a document returns
`409 confirmation_required` and a preview — it does not open a transaction,
and it does not touch the database.

```
{ code: "confirmation_required",
  preview: { statements: [
      { index: 1, kind: "update", tables: ["customers"], sql: "update customers …" } ],
    token: "wrt_…" , expiresAt: 1789… } }
```

The resubmission carries `confirmationToken`. The lane validates it against
the stored preview (token is single-use, bound to the exact document text,
and expires after five minutes — a stale token is `confirmation_expired`,
an edited document is a new preview). No token, no write: the lane cannot
be talked into executing a write by anything but the token it issued for
that exact text.

**Why a token and not a boolean.** A boolean `confirmed: true` is a
request-body assertion anyone can type; a single-use server-issued token
bound to the document text is a handshake the server can actually verify.
It also gives the UI something honest to render ("this confirmation is for
these statements") and gives drift its anchor (below).

## What the preview shows

Per write statement: its **kind** (`insert` / `update` / `delete`), its
**target tables** (parsed by the classifier from the statement, not
executed), and the **statement text**. No row estimate: an estimate
requires running the planner against a write, which is a second execution
path for the same statement, and a wrong estimate is worse than none. The
statement text is the truth; the reader confirms what they wrote.

## Execution model

- **Per-statement autocommit.** Each write statement runs alone: `begin read
write` is wrong here — the statement simply runs outside any explicit
  transaction, with `statement_timeout` set per statement as today. A
  failure on statement 3 of 5 leaves statements 1-2 applied and 3-5 not run;
  the result reports per-statement outcomes so the reader knows exactly
  where it stopped. This is the "no implicit multi-statement transactions"
  rule from the parent spec, made structural.
- **Reads in the same document still run** — before the writes, inside the
  existing read-only transaction, exactly as today. A document mixes reads
  then writes; the writes follow confirmation.
- **Cancel between statements.** The existing run map, AbortController and
  `pg_cancel_backend` path are reused; a cancel lands between write
  statements stops the document there. Cancel-during-commit keeps the
  recorded deferral (rollback either way; only the label can lie).
- **The fence still applies.** The inherited-transaction refusal
  (`OWN_TRANSACTION_COLUMN`) runs before anything else, as for reads.
- **Byte budget and row cap still apply.** `RETURNING` output flows through
  the same encoder and the same 8 MiB ledger; a truncated `RETURNING` is
  reported with `truncatedBy: "bytes"` like any other result.

## schemaHash drift guard (building it now)

The parent spec promised a `schemaHash` on every mutating request and never
shipped it; this phase is the mutating request. The schema snapshot the
connector already serves gains an `schemaHash` (md5 over the canonical
snapshot JSON). The confirmation token is issued **bound to the hash the
connector was serving when the preview was made**; a confirmed write whose
hash no longer matches returns `409 schema_drift` — hard error, nothing
executed — with a message that says to reload. A console holding a stale
schema therefore cannot confirm a write against a schema that moved, which
is the classic Prisma-mismatch failure this guard exists to prevent.

## Journal

The connector's journal already records every rpc run, including abandoned
ones (status 499). Write runs additionally record `writeCount` and
per-statement outcomes in the run result, and the journal line for a write
run that was confirmed but abandoned mid-document records the count of
statements that had already been applied — an abandoned write document must
leave an auditable answer to "how far did it get".

## UI

- The confirm sheet is a **dialog** (Base UI, like the save dialog):
  statement list with kinds and target tables, a destructive confirm button,
  and `Esc` cancels the sheet without running (the existing overlay guard
  already stands down for dialogs). Confirming re-submits with the token.
- **History** marks write runs — kinds and affected tables in the entry, so
  "what did I change" is answerable from the trail.
- The Run button does not change; the confirmation is the gate, not a second
  button. The pending-state deferral from `pending.ts` applies unchanged.
- Read-only connectors: the handshake already surfaces `readOnly`; the sheet
  is replaced by the existing refusal surface, with a new code
  `read_only_connector` naming the reason.

## Error codes (wire additions)

- `confirmation_required` (409) — with the preview payload.
- `confirmation_expired` (409) — token older than five minutes or consumed.
- `schema_drift` (409) — hash mismatch; reload.
- `read_only_connector` (403) — writes on a read-only connector.
- `write_statement` (403) — unchanged, for everything that is not DML.

## Testing strategy

Fake-driver tests pin the protocol mechanics (no-token refusal, single-use,
document-text binding, expiry, drift). Real-Postgres tests pin the behaviour
the fake cannot: a confirmed `UPDATE … RETURNING` actually changing a row,
per-statement autocommit leaving earlier statements applied when a later one
fails, cancel between statements, and the drift guard firing on a hash
changed between preview and confirm. The UI follows the house rule: driven
in the browser with measured evidence, not a Playwright suite.

## Out of phase (recorded, again, deliberately)

Transaction toggle; DDL with warnings; inline cell editing; watch mode;
column statistics; the EXPLAIN cost gate. Each is a named follow-up in the
parent spec's As-built block and stays there.

## As built (2026-09-14)

Contract `fbcc058`, classifier `b970d04`, handshake `5105840`, schemaHash
`b75f21b`+`f1ed2cc`, execution `3cb14ee`, sheet `c5b5a75`,
connector/journal `00ea301`; review fixes `7b3477b`, real-Postgres pins
`7bf1806`. The protocol, the preview's content, the journal's no-text
discipline and the sheet's behaviour landed as written, statuses 409, 409,
409 and 403 for the four new codes. Where the built thing differs, the
code won:

- **The token is 32 bare hex characters** — `randomUUID()` with the dashes
  stripped, no `wrt_` prefix as the example above showed. The TTL is five
  minutes (`CONFIRMATION_TTL_MS = 300_000`), and the store caps at
  `CONFIRMATIONS_MAX = 256` outstanding confirmations, evicting the oldest
  when a script previews in a loop — a cap review added, not this design.
- **The store binds by hash, not by text.** What is kept per token is the
  sha256 of the whole document, the schema hash and the expiry — the
  journal's no-text discipline, held by the confirmation store too — so a
  reordered document cannot borrow a token either. A mismatch (an edited
  document, an unknown or already-spent token) answers with a fresh
  preview, never an error, and the entry dies on every take, failed or not.
- **The hash is md5 over `{ dialect, tables }`, not the whole snapshot.**
  `capturedAt` sits outside it — a refresh of an unchanged database is not
  drift — and so does `readOnly`, whose flip is `read_only_connector`
  business, not schema movement. A lane that has never served a schema
  refuses a write document as `schema_drift` with its own sentence: a cold
  lane cannot confirm against a snapshot it cannot name.
- **Execution is segmented, not reads-then-writes.** The document walks in
  order: each maximal run of reads opens its own `begin read only` exactly
  as the whole-document run always did, and a write flushes the pending
  read segment ahead of it — a `select` after an `update` must see the
  update's effect, which batching reads first would have stolen. A write
  runs alone on its own session with no `begin` (the Goal's "in its own
  transaction" was the loose phrase; autocommit is the point): fence
  probe, `set statement_timeout` — session-scoped, because `set local`
  needs a transaction this path deliberately has none of — the statement,
  then `reset statement_timeout` in a `finally` before the connection
  returns to the app's pool. `applied` is the command tag's count, zero
  when a driver reports no tag; `RETURNING` rows are ordinary rows through
  the same encoder, cap and ledger.
- **Any mid-document death carries partials, not only a cancel.** A
  failing statement, a cancel between writes and the run budget all stop
  the document where it stands, and the error body carries the
  `statements` that already answered — a channel new on the wire
  (`databaseErrorSchema.statements`), for every code, not `cancelled`
  alone. The journal line stays one per run: `writeCount` on a completed
  write run, `applied` — the count the instance already kept — on one that
  died mid-document. Counts only, never text.
- **A mixed DML+DDL document refuses at the DDL.** The `write_statement`
  refusal names and locates the first write-classified statement the
  parser cannot call DML — the true offender — not the first write the
  classifier saw, which since DML became previewable is often a perfectly
  runnable statement (review finding, `7b3477b`).
- **The sheet holds the document, not the editor.** It opens from the
  rejection's own preview — a `confirmation_required` carrying one never
  reaches the error panel; a preview-less reply from a connector of
  another build falls back to panel copy — and it holds the exact text the
  token was issued for, so a draft that moved on while the sheet was open
  cannot be confirmed by mistake. Esc, the backdrop and Cancel are all
  refusals; the destructive confirm button is the only sender.
  `schema_drift` and `confirmation_expired` take the sheet with them, and
  the drift panel shows the lane's own sentence beside its title, because
  the title can name only one of the code's two cases. History marks a
  write run as `kind tables` — `update customers` — the classifier's parse
  without `applied`: the trail's question is "what did I change", and the
  count sits in `rowCount` when `RETURNING` produced one.
