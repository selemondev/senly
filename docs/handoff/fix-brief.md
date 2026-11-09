# Senly fix brief (shared by every fix agent)

Senly is an open-source TypeScript billing framework for M-PESA (Daraja). Bun + turbo monorepo; core is `packages/senly` (`@senly/core`). 93 confirmed bugs each have a failing test. Your task names the bug IDs you fix. You write code; you do not redesign.

## Where things are

- **Your worktree**: given in your task. Work only there. Branch is already checked out; `bun install` and the package build are done.
- **Main checkout (read-only for you)**: `/Users/brahanus/Desktop/senly`. Never edit, stage or commit anything there.
- **Bug report**: `/Users/brahanus/Desktop/senly/docs/superpowers/reports/2026-11-09-launch-bug-hunt.md`. One table row per bug. Read only your rows: `grep` for `^\| C-01 ` (your ID) with `gitignore: false`. Each row gives: what breaks, file:line, repro, failing test file and test name, suggested fix.
- **Failing tests**: untracked files in the main checkout at the path the row names. Copy each of your bug's test files to the same relative path in your worktree (`cp`). They are part of your commit.
- **Standards** (local only, never committed): `/Users/brahanus/Desktop/senly/docs/standards/*.md` (`payments-mpesa.md`, `server.md`, `api.md`, `security.md`, `data.md`, `tests.md`, …). Read the one for the layer you touch. Do not edit them; list needed changes in your report.

## Steps for each bug, in the order your task lists them

1. Read the report row and the code it points to. Read `skill://test-driven-development`.
2. Copy the bug's test file(s) in. Run them; confirm they fail for the reason the row states.
3. Fix the root cause with the smallest diff that follows the patterns already in that file. No refactors, no renames, no drive-by fixes, no new abstractions. Fix the same mistake everywhere it appears for that bug (the row lists the sites).
4. Run the bug's tests until they pass. Then run the test folders next to the code you touched (for example `packages/senly/tests/payments` for a payments change).
5. If an existing test pins the old, wrong behaviour, change that test in the same commit. If the new test itself asserts something wrong under the stated decision, correct it and say so in your report.
6. If the fix changes behaviour a docs page states (`apps/docs/content/**`), correct that sentence in the same commit.
7. Run on the files you touched: `bunx oxfmt <files>`, `bunx oxlint <files>` (0 errors; warnings are the repo norm), then `bun run typecheck`, and `bunx turbo run check-types --filter=<package name>` for each package you changed.
8. Commit: one commit per bug, holding the fix, its tests and its docs line. Then go to the next bug.

Never run the whole suite; integration does that after each fix lands. Never push, never open pull requests, never spawn sub-agents, never `git stash`, never rewrite commits other than your own on your branch.

## Running tests

```
export PATH="$HOME/.local/bin:$HOME/.local/container-tools/bin:$PATH"
export TURBO_CACHE_DIR=/Users/brahanus/Desktop/senly/.turbo/cache
bunx vitest run --project root <test paths> --maxWorkers=2
```

- `*.integration.test.ts` files start their own Postgres/Redis/MySQL containers through the harness. Docker (Colima) is running and shared with other agents: never start or stop Colima, never run `docker rm`, `docker kill`, `docker stop` or any `prune`. A timeout under load: rerun that file once before treating it as a failure.
- Tests import sibling packages from `dist`. After changing any package other than `packages/senly`, run `bunx turbo build --filter='./packages/*' --ui=stream` before testing.
- Type tests (`*.test-d.ts`) run under `bunx turbo run check-types --filter=@senly/core`.
- Fixture facts: a finalized invoice needs `number`; hand-built contexts need `dunning: DEFAULT_DUNNING_CONFIG`, a `secret` of 24-64 bytes (`SECRET` in `packages/senly/tests/support/test-clock-harness.ts`), and `options.redis` with `consumeAll`; raw `pg` returns bigint columns as strings.

## Code rules

- Tabs, 80 columns, oxfmt and oxlint as configured. TypeScript strict; no `any`, no `@ts-ignore`.
- **No comments that explain code**: no line, block or doc comment saying what code does, how, or why. Allowed only: a one-sentence trade-off, `// SAFETY:` where the linter demands it, tool directives. Remove none of the existing comments unless your change makes them wrong.
- `vi.mock` is banned: use injected `fetch`, fakes, `vi.spyOn`. Time comes from `now()` / `realClock`, never `Date.now()` in source.
- Money is integer minor units; follow `packages/senly/src/payments/money-scale.ts`. State changes go through the machines in `packages/machines` and compare-and-set helpers (`update…IfCurrent`).
- Schema changes: follow `packages/senly/src/schema-registry` conventions and regenerate whatever the repo generates from it (`schema-version-lock.json`, `generated/`, `tests/support/schema.*.sql`); find the generator script in `package.json` before hand-editing generated files. Existing databases need a migration path.
- Tests keep the style of the neighbouring test files.

## Wording (error messages, docs sentences)

Only when you write or change a sentence a user reads: first read `~/.cache/bgs.txt` lines 1-1100, then follow: third person, never "you/your/we/our"; state the fact, no "so/because/which means", no internals; plain short words; nothing vague; no new claims. Never rewrite sentences beyond the one the fix makes false. Install or run commands keep the npm/pnpm/yarn/bun picker.

## Commit messages

- Conventional form the repo uses: `fix(core): …`, scopes `core`, `studio`, `machines`, `cli`, `errors`, `logger`, `docs`, `react`, `shared`.
- Subject, imperative, max 100 columns: names the exact function, route or behaviour and what it does now. Banned as main verb or object: polish, improve, update, tweak, clean up, refine, fix issues, various, misc.
- Body, 1-3 sentences wrapped at 100: the observed problem, the cause, the chosen fix. No test reports.
- **Never mention** bug IDs (C-01…), reports, plans, specs, tasks, reviews, agents, or `docs/superpowers`, `docs/standards`.
- Before `git commit`: `git status --short`; stage only your fix files. Never stage `.agents/`, `.claude/`, `AGENTS.md`, `CLAUDE.md`, `docs/superpowers/`, `docs/standards/`, `BILLING-REMAINING-WORK.md`. Husky runs oxlint and oxfmt on commit; never use `--no-verify`.

## When the fix is not clear-cut

A choice that changes public behaviour beyond what your task states, or two defensible designs: stop that bug, write the options with their cost in your report, and continue with your next bug. Do not guess on money paths.

## Final report (your last message)

Per bug: ID · commit SHA · files changed · tests run with pass/fail counts · what stayed unverified. Then: breaking or behaviour changes a user of the package would notice; changes needed in `docs/standards/*.md` or `BILLING-REMAINING-WORK.md` (file, line, new sentence); anything that needs a Daraja sandbox check.
