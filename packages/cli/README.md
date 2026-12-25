<p align="center">
  <a href="https://senly.dev"><img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly CLI</h1>

<p align="center">
  Initialize billing configuration, inspect workspace health, and apply database migrations from the terminal.
</p>

<p align="center">
  <a href="https://senly.dev/docs/cli/installation"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/cli">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

The CLI scaffolds billing files, checks project configuration, previews SQL migrations, launches Studio, forwards webhook deliveries, and triggers local sandbox payments during development.

## Requirements

| Requirement | Supported version      |
| ----------- | ---------------------- |
| Node.js     | `24` or later (or Bun) |

## Install

| Package manager | Command                           |
| --------------- | --------------------------------- |
| npm             | `npm install -D @senlys/cli@next` |
| pnpm            | `pnpm add -D @senlys/cli@next`    |
| Yarn            | `yarn add -D @senlys/cli@next`    |
| Bun             | `bun add -D @senlys/cli@next`     |

## Preview setup in an existing app

From an application directory that contains `package.json`, preview planned package installs and file changes before modifying the workspace.

| Package manager | Command                                       |
| --------------- | --------------------------------------------- |
| npm             | `npx senly init --dry-run --no-migrate`       |
| pnpm            | `pnpm exec senly init --dry-run --no-migrate` |
| Yarn            | `yarn senly init --dry-run --no-migrate`      |
| Bun             | `bun run senly init --dry-run --no-migrate`   |

The dry run prints planned package installs and the file diff without editing files or applying migrations. With `DATABASE_URL` set, remove both `--dry-run` and `--no-migrate` from the command above in the same application to install packages, write files, and apply database migrations. Read the [`init` command reference](https://senly.dev/docs/cli/init) for every flag and supported database.

## Trigger local payments

### M-PESA subscription invoice

Set `testClocks: true` in `createSenly` in development only. Follow [Configure Local Email](https://senly.dev/docs#configure-local-email) and start the local development server with `NODE_ENV=development`. In a second terminal, trigger M-PESA `invoice.paid` with sandbox number `254708000001`.

| Package manager | Command                                                                                          |
| --------------- | ------------------------------------------------------------------------------------------------ |
| npm             | `NODE_ENV=development npx senly trigger invoice.paid --network mpesa --phone 254708000001`       |
| pnpm            | `NODE_ENV=development pnpm exec senly trigger invoice.paid --network mpesa --phone 254708000001` |
| Yarn            | `NODE_ENV=development yarn senly trigger invoice.paid --network mpesa --phone 254708000001`      |
| Bun             | `NODE_ENV=development bun run senly trigger invoice.paid --network mpesa --phone 254708000001`   |

The command marks the first invoice `PAID`, emits `invoice.paid`, advances the test clock past renewal, and leaves the renewal invoice `OPEN` for the next payment.

### Stablecoin payment intent

Set `testClocks: true` in `createSenly` in development only and start the local application with `NODE_ENV=development`. In a second terminal, trigger `payment_intent.succeeded` with `--currency USD` and omit `--phone`.

| Package manager | Command                                                                                |
| --------------- | -------------------------------------------------------------------------------------- |
| npm             | `NODE_ENV=development npx senly trigger payment_intent.succeeded --currency USD`       |
| pnpm            | `NODE_ENV=development pnpm exec senly trigger payment_intent.succeeded --currency USD` |
| Yarn            | `NODE_ENV=development yarn senly trigger payment_intent.succeeded --currency USD`      |
| Bun             | `NODE_ENV=development bun run senly trigger payment_intent.succeeded --currency USD`   |

The CLI selects the first active or simulated `USD` payment option, confirms the payment intent, and waits for `payment_intent.succeeded`.

## Project commands

| Command                   | Purpose                                                                       |
| ------------------------- | ----------------------------------------------------------------------------- |
| `senly init --no-migrate` | [Set up billing without applying migrations](https://senly.dev/docs/cli/init) |
| `senly doctor`            | [Inspect project configuration](https://senly.dev/docs/cli/doctor)            |
| `senly migrate --dry-run` | [Preview database changes](https://senly.dev/docs/cli/migrate)                |
| `senly studio`            | [Open the local dashboard](https://senly.dev/docs/cli/studio)                 |
| `senly listen`            | [Listen for webhook deliveries](https://senly.dev/docs/cli/listen)            |
| `senly trigger`           | [Trigger simulated events in development](https://senly.dev/docs/cli/trigger) |

## Documentation

- [Installation and runtime requirements](https://senly.dev/docs/cli/installation)
- [JSON output](https://senly.dev/docs/cli/json-output)
- [Exit codes](https://senly.dev/docs/cli/exit-codes)
- [Continuous integration](https://senly.dev/docs/cli/ci)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/cli/LICENSE). © 2026 Senly.
