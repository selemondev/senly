# Launch fixes: where the work stopped

Stopped by the owner on 2026-11-09 at 15:30 (local). Phase 4 of 4: fix the 93 confirmed bugs, one commit and one pull request per fix, merged into `dev`.

**These notes are merged into `dev` at the owner's request. Remove `docs/handoff/` before the repository goes public: `bug-report.md` describes security bugs that are not fixed yet.**

## Start here on the other machine

1. `git checkout dev && git pull`
2. Read the "State of each fix" table below.
3. Review, then land the 14 written commits that are not merged (commands under "How to land a fix").

## Counts

| State                                                  | Fixes                                                                                                         |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| Merged into `dev`                                      | 4 of 93: C-01 (#740), C-02 (#741), C-03 (#742), C-04 (#744). Also 6 test pull requests: #735 to #739 and #743 |
| Written and committed on a `lane/*` branch, not merged | 12 bugs in 14 commits (includes the Postgres harness change and 1 extra security fix)                         |
| Half-written, saved as patches in `docs/handoff/wip/`  | 13 bugs in 9 patches                                                                                          |
| Not started                                            | 64                                                                                                            |

Nothing was tested as a whole after the fixes: the owner's last instruction was "fixes first, tests last". The 4 merged fixes went in without a finished review and without a full test run; only lint and typecheck ran on each push.

## Rules the owner set during this phase

- Plan on Fable 5.2. Write code on Opus 5.5. Review code on Fable 5.2, in a separate agent from the author.
- Fixes first, tests last: no full suite after each fix. One full run at the end, then repair what broke.
- No bug IDs in commit messages or pull requests. The ID to commit mapping lives in this file.
- Each fix: its own commit, its own pull request into `dev`, merged with a merge commit (as #733 was). `main` stays untouched.
- Stop all work when the 7-day usage of the `seleb*` Anthropic account reaches 90%. It was 77% at the stop.

## State of each fix

Branch names are on `origin`. "Review" is the Fable 5.2 review.

### Written and committed

| ID                                  | Branch                          | Commit               | Review                                                                               |
| ----------------------------------- | ------------------------------- | -------------------- | ------------------------------------------------------------------------------------ |
| C-01                                | merged, #740                    | `f6f32227d` on `dev` | not reviewed; author stopped before reporting                                        |
| (harness triggers, Postgres)        | `lane/freeze-trigger`           | `4743d8bb5`          | not reviewed; MySQL harness not done; which tests now fail under triggers is unknown |
| C-02                                | merged, #741                    | `2a060fab8` on `dev` | review stopped before its report                                                     |
| H-02                                | `lane/stk-late-success`         | `8c8dddd45`          | not reviewed                                                                         |
| C-03                                | merged, #742                    | `094e17e45` on `dev` | review stopped before its report                                                     |
| C-04                                | merged, #744 (test commit #743) | `041d4f4b9` on `dev` | review stopped before its report                                                     |
| C-05                                | `lane/c2b-receipts`             | `05175c181`          | review stopped before its report                                                     |
| H-04                                | `lane/c2b-receipts`             | `3e225d6f4`          | not reviewed                                                                         |
| H-05                                | `lane/c2b-receipts`             | `181a5c641`          | not reviewed                                                                         |
| C-06                                | `lane/better-auth-link`         | `e6b59069f`          | not reviewed                                                                         |
| H-10                                | `lane/better-auth-link`         | `0482030eb`          | not reviewed                                                                         |
| C-06, second attack (see decisions) | `lane/better-auth-link`         | `6153c7d0b`          | not reviewed                                                                         |
| C-07                                | `lane/stk-callback-items`       | `f1b2ccd22`          | reviewed: fix first (see below)                                                      |
| H-01                                | `lane/stk-callback-items`       | `4ca6f133b`          | not reviewed                                                                         |
| H-06                                | `lane/breaker`                  | `18ae51308`          | review stopped before its report                                                     |
| H-12                                | `lane/billing-credit`           | `85223121a`          | not reviewed; author stopped before reporting                                        |
| H-13                                | `lane/billing-credit`           | `8e852bf96`          | not reviewed; author stopped before reporting                                        |
| H-20                                | `lane/checkout-visitor`         | `c9b1aa239`          | not reviewed                                                                         |

### Half-written (apply the patch to continue)

Each patch is `git diff HEAD` plus new files, taken when the author was stopped. Apply with `git apply docs/handoff/wip/<name>.patch` on the base named here. None was checked.

| IDs         | Patch                      | Base                                                                                 | What it holds                                                                                      |
| ----------- | -------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| C-07 rework | `stk-callback-items.patch` | `f1b2ccd22` (also `lane/stk-callback-items-rework`); rebase `4ca6f133b` on top after | review fixes 2 to 4 for C-07                                                                       |
| H-22        | `stk-late-success.patch`   | `lane/stk-late-success` (`8c8dddd45`)                                                | started in `providers/daraja/callback-log.ts`                                                      |
| H-03, H-21  | `status-poll.patch`        | `dev` at `97ffa51ac`                                                                 | worker, internal adapter, context types                                                            |
| H-07, H-08  | `node-env.patch`           | `dev` at `97ffa51ac`                                                                 | core init, certificates, std-env, Studio handshake                                                 |
| H-09, H-16  | `studio-console.patch`     | `dev` at `97ffa51ac`                                                                 | test files only; no source change yet                                                              |
| H-11        | `checkout-visitor.patch`   | `lane/checkout-visitor` (`c9b1aa239`)                                                | test files only; design not chosen (see decisions)                                                 |
| H-14, H-15  | `checkout-tax.patch`       | `dev` at `97ffa51ac`                                                                 | session discount, checkout route, internal adapter                                                 |
| H-17, H-18  | `packaging.patch`          | `dev` at `97ffa51ac`                                                                 | `package.json` and `bun.lock` only (a dependency was added; check which and why before keeping it) |
| H-19        | `kysely-ledger.patch`      | `dev` at `97ffa51ac`                                                                 | `decodeRow` change in the Kysely adapter                                                           |

### Not started (64)

- High: none. Every high item is written or half-written.
- Medium: all 43 (M-01 to M-43).
- Low: all 21 (L-01 to L-21).
- H-22, H-03, H-21, H-07, H-08, H-09, H-16, H-11, H-14, H-15, H-17, H-18, H-19 are half-written above, not here.

Planned grouping for the medium and low items (one agent per group, same files):

- Refunds and ledger: M-01, M-02, M-23, M-43, M-03
- STK settle: M-42, M-08
- Daraja client: M-04, M-05, M-10, M-11, L-01, M-06
- Paybill receipts: M-14, M-27, L-08, L-11, L-21
- Checkout: M-25, M-24, M-20, L-14, M-22
- Billing and webhooks: M-29, M-28, L-02, M-13, M-15, L-04, L-05, M-41
- Startup and environment: M-32, M-30, M-31, M-36, M-12, M-34, M-35, M-37
- Studio and CLI: L-19, L-17, M-38
- Packaging and types: L-18, L-20
- Database adapters: M-18, M-16, M-17, M-39, L-07, and the `adapter-increment` test that needs a decision
- Errors, logger, webhooks package: M-07, M-09, M-33, L-03, L-12, L-06
- Inputs, phones, idempotency: M-19, M-21, M-26, M-40, L-09, L-10, L-13, L-15, L-16

## Review findings not yet applied

C-07 (`f1b2ccd22`), verdict "fix first":

1. Done: the H-01 test moved out of the C-07 commit into `4ca6f133b`.
2. `contracts.ts:282-296` calls `String(item.Value)`; only a name set stops it writing the text `"undefined"` as a receipt. Make the reader unable to do that.
3. `{ "Name": "Balance", "Value": null }` still throws. Treat `null` like a missing `Value`.
4. A `PhoneNumber` or `TransactionDate` item with no value rejects the whole callback, while a missing item parses. Treat valueless as missing for those two; keep rejecting a valueless `Amount` or `MpesaReceiptNumber`.

Items 2 to 4 are what `stk-callback-items.patch` was doing.

## Decisions taken (owner said: best and industry standard)

- **C-01**: a late M-PESA success on a CANCELED intent is captured. CANCELED leaves the freeze trigger; SUCCEEDED stays frozen for status and money columns.
- **C-05**: a receipt-number match wins inside the time window only. No unbounded scan, no schema change.
- **C-06**: an unverified email that matches an existing customer gets 403 `BETTER_AUTH_EMAIL_NOT_VERIFIED` (`customers.email` is unique). Second attack found while fixing: a stranger signs up first, unverified, with the victim's email; the victim's later verified sign-up was linked to the stranger's customer. Fix `6153c7d0b`: 403 `BETTER_AUTH_CUSTOMER_ALREADY_LINKED`.
- **H-10**: the `subject-updated` webhook body takes `email_verified`; without `true` the email is not synced. This breaks existing senders of that webhook.
- **H-07, H-08**: an unset or unknown `NODE_ENV` counts as production everywhere. Only `development` and `test` relax checks. Studio is read-only then.
- **Twin pulled receipts test** (`rail-stress`): updated to claim-on-arrival (`b08bd733e`).
- **H-11**: not decided. Requirement set: typing an email proves nothing; a visitor must not change an existing customer's entitlements or debts without a completed payment from that session. The agent was to propose 2 to 3 designs first.
- **B2C, B2B, account balance**: not built. See `b2c-scope.md`.

## Behaviour changes a package user will notice (list for the release notes)

- `POST /refunds` answers 409 `REFUND_REVERSAL_UNCONFIRMED` while an earlier refund's reversal is unconfirmed (C-03).
- `/better-auth/customer/resolve` answers 403 in the two cases above; `subject-updated` needs `email_verified: true` to change an email (C-06, H-10).
- `STKCallbackBody` items have `Value?: string | number`; `TransactionStatusResultBody` values accept numbers (C-07, H-01).
- A paybill receipt from another phone that carries an STK payment's reference is no longer claimed by that payment (C-04).
- The Daraja breaker no longer opens on customer refusals (H-06).

## Lines to add to the local standards files (never committed)

- `docs/standards/payments-mpesa.md`: unrecorded-prompt success matches a PROCESSING or FAILED intent of the last 24 hours, confirmed by STK query (C-02); paybill receipt matching rule with the 60 s / 30 min window (C-04, C-05); unconfirmed FAILED refunds count against the refundable amount (C-03); breaker counts only transport failures, timeouts, 5xx, 429 and auth failures (H-06).
- `docs/standards/security.md`: the two Better Auth linking rules (C-06, H-10).
- `docs/standards/server.md:75` reads wrong after C-01 (late callbacks do change a CANCELED intent).

## Daraja sandbox checks collected so far

1. STK success callback: does `Balance` arrive with no `Value`, or with `null`? (C-07)
2. Reversal and Transaction Status Results: are `Amount`, `TransCompletedTime`, `Charge` JSON numbers? (H-01)
3. A reversal declined with ResultCode 1: does Transaction Status later report Declined, Cancelled or Expired? Only those free the refundable amount. (C-03)
4. Pull `trxDate` and C2B `TransTime` time zone: a 3-hour shift pushes real receipts outside the 30-minute window. (C-05)
5. A late success after the 5-minute sweep with no CheckoutRequestID stored: STK Query returns ResultCode 0 and the intent settles. (C-02)
6. How Daraja returns 500.001.1001 under load. (H-06)

The six checks from the bug report still apply (`bug-report.md`, last sections).

## How to land a fix

```bash
git fetch origin
git checkout -B fix/<short-name> origin/dev
git cherry-pick <commit>
git push -u origin fix/<short-name>        # the pre-push hook runs lint and typecheck
gh pr create --base dev --title "<commit subject>" --body "<commit body>"
gh pr merge --merge
```

`scripts/land.sh ID:sha …` does the same for several fixes in a row and appends to a ledger. It holds paths from the first machine (`~/Desktop/senly-wt/integration`, `~/.cache/senly-launch-hunt`); change them first.

Order for what is left: C-05, C-06 (three commits), C-07, then the high items, then the harness commit `4743d8bb5`. `lane/stk-late-success` (H-02) touches `packages/senly/src/queue/workers/worker.ts`, which C-01 and C-02 changed; a cherry-pick conflict is possible there.

## The tests

- The 92 new test files (one or more per bug) are on `dev` at their real paths under `packages/*/tests/` and `packages/senly/tests/types/`. About 150 tests in them fail until their bug is fixed, so the suite on `dev` is red by that amount. A lane commit that carries its own test file conflicts on that file in the cherry-pick: keep the lane commit's version.
- Baseline on `dev` after #735 to #739: 6,976 tests, 6,940 pass, 21 fail (all 21 belong to listed bugs or to two decision tests), 11 skipped.
- Full run: `bunx vitest run --project root --maxWorkers=5` with Docker running (Postgres 16, Redis 7, MySQL 9.7 images). About 7.5 minutes. `scripts/verify.sh` runs build, lint, format, typecheck, `tsc --noEmit`, `check-types` and the suite.
- The test harness leaves Docker volumes behind: run `docker volume prune -af` after big runs.

## Files in this folder

- `bug-report.md`: the 93 bugs with file:line, repro, test name and suggested fix. Paths that start with `docs/superpowers/` or `/Users/brahanus/` refer to the first machine.
- `b2c-scope.md`: what B2C, B2B and account balance would take.
- `fix-brief.md`, `review-brief.md`: the instructions given to the fix and review agents. `fix-brief.md` predates "tests last": skip its test-running steps beyond one run of the bug's own test file.
- `merged.tsv`: what is merged so far (11 pull requests).
- `wip/`: the 9 patches.
- `scripts/`: `land.sh`, `verify.sh`, `gate.py`, `compare.py`, `usage-watch.sh`.

## Not on the remote

- `docs/standards/*.md` and `BILLING-REMAINING-WORK.md` (local only by rule; not updated yet for these fixes).
- The first machine's 17 fix worktrees under `~/Desktop/senly-wt/fix-*` and its Colima setup.
- The session ran its planning on `anthropic/claude-fable-5-2`; fix agents ran on `anthropic/claude-opus-5-5`; reviewers on `anthropic/claude-fable-5-2`.
