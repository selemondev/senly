# Agent notes

## End-to-end tests

All end-to-end and UI verification uses the [e2e](https://tester.army/e2e) runner. Read
`.agents/skills/e2e/SKILL.md` before writing or running a test, and extend the existing suites
instead of writing one-off browser scripts.

- Each app owns `e2e.config.ts` and `tests/**/*.e2e.ts` beside its `package.json`, and a
  `test:e2e` script. `bun run test:e2e` at the root runs every suite through turbo after each
  app's build.
- Agent steps use the shared `agents` from `tools/e2e/agents.ts`: Claude Sonnet through the
  GitHub Copilot plan. Sign in once with `npx e2e login github-copilot` (it reuses the gh CLI
  login). No API key is needed.
- Run one file with `npx e2e run tests/<file>.e2e.ts` from the app directory. Results land in
  `.e2e/report.json`, which is gitignored.
