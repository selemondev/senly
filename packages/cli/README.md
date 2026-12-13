<p align="center">
  <a href="https://beta.senly.dev"><img src="https://beta.senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly CLI</h1>

<p align="center">
  Initialize billing configuration, inspect workspace health, and apply database migrations from the terminal.
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs/cli/installation"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/cli">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

## Quick start

The CLI requires Node.js 24 or later (or Bun). Deno is not supported. From an application directory with `package.json`, run `senly init --dry-run --no-migrate` to inspect planned package installs and file changes.

| Package manager | Install                           | Run                                           |
| --------------- | --------------------------------- | --------------------------------------------- |
| `npm`           | `npm install -D @senlys/cli@next` | `npx senly init --dry-run --no-migrate`       |
| `pnpm`          | `pnpm add -D @senlys/cli@next`    | `pnpm exec senly init --dry-run --no-migrate` |
| `Yarn`          | `yarn add -D @senlys/cli@next`    | `yarn senly init --dry-run --no-migrate`      |
| `Bun`           | `bun add -D @senlys/cli@next`     | `bun run senly init --dry-run --no-migrate`   |

After reading the planned diff, run `senly init --no-migrate` and then `senly doctor`. Preview pending database changes with `senly migrate --dry-run`.

## Project commands

| Command                      | Purpose                                                                            |
| ---------------------------- | ---------------------------------------------------------------------------------- |
| `senly init --no-migrate`    | [Set up billing without applying migrations](https://beta.senly.dev/docs/cli/init) |
| `senly doctor`               | [Inspect project configuration](https://beta.senly.dev/docs/cli/doctor)            |
| `senly migrate --dry-run`    | [Preview database changes](https://beta.senly.dev/docs/cli/migrate)                |
| `senly studio`               | [Open the local dashboard](https://beta.senly.dev/docs/cli/studio)                 |
| `senly listen`               | [Listen for webhook deliveries](https://beta.senly.dev/docs/cli/listen)            |
| `senly trigger invoice.paid` | [Send a test event in development](https://beta.senly.dev/docs/cli/trigger)        |

## Documentation

- [Installation and runtime requirements](https://beta.senly.dev/docs/cli/installation)
- [JSON output](https://beta.senly.dev/docs/cli/json-output)
- [Exit codes](https://beta.senly.dev/docs/cli/exit-codes)
- [Continuous integration](https://beta.senly.dev/docs/cli/ci)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/cli/LICENSE). © 2026 Senly.
