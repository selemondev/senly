<p align="center">
  <a href="https://senly.dev"><img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Studio</h1>

<p align="center">
  Inspect local billing records, webhooks, test clocks, and background jobs in a browser during development.
</p>

<p align="center">
  <a href="https://senly.dev/docs/studio/launch"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/studio">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

Studio connects to a local billing instance module and displays customers, subscriptions, invoices, webhook deliveries, test clocks, background jobs, and the API Reference. Read-only mode restricts the session to inspection without changing database records.

## Requirements

| Requirement | Supported version      |
| ----------- | ---------------------- |
| Node.js     | `24` or later (or Bun) |

## Install

| Package manager | Command                              |
| --------------- | ------------------------------------ |
| npm             | `npm install -D @senlys/studio@next` |
| pnpm            | `pnpm add -D @senlys/studio@next`    |
| Yarn            | `yarn add -D @senlys/studio@next`    |
| Bun             | `bun add -D @senlys/studio@next`     |

## Start in read-only mode

Make sure that `./src/billing.ts` exports a configured `billing` instance. The command starts Studio against that module in read-only mode without opening a browser tab.

| Package manager | Command                                                              |
| --------------- | -------------------------------------------------------------------- |
| npm             | `npx studio --instance ./src/billing.ts --read-only --no-open`       |
| pnpm            | `pnpm exec studio --instance ./src/billing.ts --read-only --no-open` |
| Yarn            | `yarn studio --instance ./src/billing.ts --read-only --no-open`      |
| Bun             | `bun run studio --instance ./src/billing.ts --read-only --no-open`   |

Studio prints the local URL in the terminal, skips opening a browser tab, and restricts the session to read-only inspection.

## Launch options

| Flag                | Behavior                                 |
| ------------------- | ---------------------------------------- |
| `--instance <path>` | Path to the billing instance module      |
| `--read-only`       | Restrict the session to inspection       |
| `--no-open`         | Print the URL without opening a browser  |
| `--port <number>`   | Select a port from `4983` through `4993` |
| `--help`            | Print command usage                      |

## Documentation

- [Launch Studio](https://senly.dev/docs/studio/launch)
- [Local development](https://senly.dev/docs/studio/local-workflow)
- [Access controls](https://senly.dev/docs/studio/access)
- [Inspect webhook deliveries](https://senly.dev/docs/studio/webhooks)
- [Troubleshooting](https://senly.dev/docs/studio/troubleshooting)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/studio/LICENSE). © 2026 Senly.
