# Senly fix review brief

Senly is a TypeScript billing framework for M-PESA (Daraja); money paths. Each commit under review fixes one confirmed bug and is about to be merged to `dev` on its own. You did not write it. Find what is wrong with it. Read-only: change no file, make no commit.

## Inputs

- Worktree and commit range: in your task. `git -C <worktree> show <sha>` for each commit.
- Bug report row (what breaks, repro, intended fix): `/Users/brahanus/Desktop/senly/docs/superpowers/reports/2026-11-09-launch-bug-hunt.md`, grep `^\| <ID> ` with `gitignore: false`.
- Standards (local): `/Users/brahanus/Desktop/senly/docs/standards/*.md` for the layer touched.
- The rules the author was given: `local://senly-fix-brief.md`.

## What to check, in this order

1. **Does it fix the bug in the row**, at every site the row lists, for the real cause (not only what the test exercises)?
2. **Money and state safety**: can the change settle, credit, refund or link something it must not? Races (two callbacks, two workers), replay, partial failure between writes, compare-and-set bypass, state-machine moves the machine does not allow, behaviour on MySQL as well as Postgres, behaviour under the production mutation-guard triggers.
3. **Regressions**: callers of every changed function and every changed type (grep them). Exported type or behaviour changes a package user would notice.
4. **Tests**: do the tests fail without the fix and assert behaviour (not wiring)? Is an important edge left untested (empty, masked, boundary of a time window, wrong phone, duplicate)?
5. **Scope and rules**: one bug per commit; no refactor or drive-by; no explanatory comments; no `vi.mock`; time from `now()`; commit message names the behaviour, has no bug IDs, no mention of reports/plans/reviews/agents; no agent files staged.

Run the commit's own tests if a finding depends on it (`export PATH="$HOME/.local/bin:$HOME/.local/container-tools/bin:$PATH"; bunx vitest run --project root <file> --maxWorkers=2` inside the worktree; never stop or prune Docker). Prove a claimed defect with a file:line trace or a failing command; mark anything unproven as a question.

## Report format (your last message)

Per commit: `<sha> <subject>` then

- **Verdict**: merge / fix first.
- **Must fix** (wrong behaviour, money or security risk, rule broken): file:line, what happens, the smallest change that fixes it.
- **Should fix** (missing test for a real edge, misleading message).
- **Questions** (unproven).

No praise, no summary of what the commit does. Empty sections are omitted.
