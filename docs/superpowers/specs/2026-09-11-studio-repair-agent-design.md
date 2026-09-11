# Studio Repair Agent — Design

Date: 2026-09-11
Status: Planned (Phase 10; not started)
Scope: `packages/studio/src/repair` (new), `packages/studio/src/server/connector.ts`,
`packages/studio/ui/src/shell/report-issue.tsx`

## Problem

Studio can already report a bug: the settings menu opens a pre-filled GitHub
issue with diagnostics attached
(`packages/studio/ui/src/shell/report-issue.tsx`). Every report takes the same
route — into a queue, waiting for a maintainer.

Most of them do not need one. "The table rows are too tall", "this label wraps",
"the empty state is unreadable in dark mode" are defects in Studio's own
presentation layer, in a repo the developer already has checked out, with a dev
server already running and a browser already open on the broken screen. A coding
agent can see the screen, change the CSS, and show the result. Waiting days for
a maintainer to do the same thing is the whole cost.

The reports that _do_ need a human are the ones that touch money or contracts:
the API surface, the database, the schema, the ledger. Those must never be
touched by an agent running unattended on a developer's machine.

So the question is not "can an agent fix bugs" — it is **where the line sits,
and what enforces it**.

## The line

The boundary is **file ownership, declared up front and checked twice** — not a
judgement the model makes at runtime, and not "try it and see if the tests
pass".

**Repairable** — Studio's own presentation, and nothing else:

- `packages/studio/ui/src/**/*.css`
- `packages/studio/ui/src/**/*.tsx` — markup and class names
- `packages/studio/ui/tests/**`

**Always escalates to a human**, no exceptions and no override flag:

- `packages/senly/**` — the SDK, the API routes, the ledger, payments
- `packages/schema/**` and any `*.schema.ts` — the schema compiler and tables
- `packages/studio/src/**` — the connector, the lanes, the SQL the explorer runs
- Anything under a `migrations/` directory, any `.sql` file
- `package.json`, lockfiles, CI config, anything in `.github/`

The list is expressed as two arrays of globs in one file
(`packages/studio/src/repair/boundary.ts`) so a reader can audit the whole
policy in one screen. It is enforced at two gates:

1. **Declared intent.** The agent must emit the files it intends to touch
   before it edits. Any path outside the repairable set stops the run.
2. **Actual diff.** After the run, `git diff --name-only` is checked against
   the same set. A violation reverts the working tree and escalates.

Gate 2 exists because gate 1 is a promise from a model. Gate 2 is arithmetic on
a git diff.

## Why not classify by symptom

The obvious design is to classify the _report_: "row height" → UI,
"wrong total" → escalate. That fails on the report that sounds like styling and
is not: "the amount column is cut off" can be a CSS width or a money formatter
that emits 14 digits. Symptom classification would hand the second one to the
agent.

Classifying by the _files a fix would touch_ inverts this safely. The agent may
investigate anything — it needs to read the lane code to understand the column —
but it may only **write** inside the repairable set. A fix that requires
touching the formatter stops at gate 1 and escalates with everything it learned
attached, which is a better bug report than the human would have written.

## Flow

```
Report dialog  ──POST /api/studio/report──▶  connector (dev-only)
                                                   │
                                            journal to .senly/reports/<id>/
                                                   │
                                    ┌──────────────┴──────────────┐
                              repairable?                    not repairable
                                    │                              │
                          spawn agent on branch            GitHub draft with
                          studio/repair/<id>               diagnostics + triage
                                    │
                     ┌──────────────┴──────────────┐
                 diff inside boundary        violation / timeout
                     │                              │
              "Fixed — review the diff"      revert, then GitHub draft
```

The connector never edits files itself. It spawns the agent as a child process
the same way the tunnel plugin supervises `cloudflared`
(`packages/senly/src/plugins/tunnel/cloudflared.ts`) — that precedent also gives
us its testing shape: a stub binary on `PATH`, no network, no model calls in CI.

## Safety invariants

Each is a test, not a paragraph:

1. **Development only.** The route 404s unless `handshake.environment` is
   `development`. Not a warning — the route does not exist otherwise.
2. **Never on a read-only connector.** `--read-only` disables repair.
3. **Loopback only.** Same origin guard the rest of the connector already
   applies (`packages/studio/src/security`).
4. **Opt-in.** Repair is off unless the developer passes `--repair` (or sets
   `SENLY_STUDIO_REPAIR=1`). A fresh checkout never spawns an agent.
5. **Never on the working branch.** The runner requires a clean tree, then
   branches `studio/repair/<id>`. A dirty tree escalates instead — the agent
   must never mix its edits with the developer's.
6. **Never commits to `main`**, never pushes, never opens a PR. The deliverable
   is a local branch and a diff a human reads.
7. **One attempt, bounded.** A single run with a wall-clock budget
   (default 5 min). Exceeded → kill the process tree, revert, escalate.
8. **Journalled.** `.senly/reports/<id>/` holds the report, the declared file
   list, the diff, stdout, and the verdict. Nothing about a run is invisible.

Invariant 5 is the one that bites in practice: developers run Studio _while
working_. The clean-tree requirement is why the default outcome is escalation,
not repair, and that is the correct default.

## What the agent is given

The report body, the diagnostics already attached to it (route, environment,
versions, browser), the repairable glob list, and the URL of the running
connector so it can open the broken screen itself. It is told to reproduce
first, fix second, and prove the fix by screenshot or by a test that fails
before and passes after — the same bar a human contributor is held to.

It is not given credentials, the database URL, or write access to anything
outside the repo.

## Escalation is the same path, better fed

When the agent declines, times out, or crosses the boundary, the report becomes
the GitHub draft that Studio already knows how to open — plus a **triage note**:
what the agent tried, the files it wanted to touch, and why it stopped. The
maintainer reads a report that has already been investigated.

The UI for escalation does not change: the same draft, from the same dialog.

## What the reporter sees

The dialog gains one status line after submit, because a fix that takes three
minutes must not look like a hung button:

- `Looking at it…` while the runner is alive
- `Fixed on studio/repair/<id> — review the diff` with the touched files listed
- `Sent to maintainers` with the GitHub draft opened, when it escalates

No progress bar, no streaming agent output. Studio is not an agent console.

## Open questions

- **Which agent.** The runner spawns a configured command
  (`SENLY_STUDIO_REPAIR_CMD`, default `omp`), passing the report path. Binding
  to one vendor's CLI in the runner would be wrong; the contract is argv plus a
  JSON file on disk.
- **Screenshot evidence.** The agent has the connector URL and can drive a
  browser, but Studio should not require one to be installed. Phase 10 accepts
  a test as proof when no browser is available.
- **Multi-report queue.** One run at a time, reports queue. Concurrency is not
  worth its complexity until repair is proven useful.
