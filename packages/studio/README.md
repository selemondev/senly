<p align="center">
  <a href="https://beta.senly.dev"><img src="https://beta.senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Studio</h1>

<p align="center">
  Inspect local billing records, webhooks, test clocks, and background jobs in a browser during development.
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs/studio/launch"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/studio">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

## Quick start

Studio requires Node.js 24 or later (or Bun). Deno is not supported. Start the local server in read-only mode against the billing instance without opening a browser tab.

| Package manager | Install                              | Run                                                                  |
| --------------- | ------------------------------------ | -------------------------------------------------------------------- |
| `npm`           | `npm install -D @senlys/studio@next` | `npx studio --instance ./src/billing.ts --read-only --no-open`       |
| `pnpm`          | `pnpm add -D @senlys/studio@next`    | `pnpm exec studio --instance ./src/billing.ts --read-only --no-open` |
| `Yarn`          | `yarn add -D @senlys/studio@next`    | `yarn studio --instance ./src/billing.ts --read-only --no-open`      |
| `Bun`           | `bun add -D @senlys/studio@next`     | `bun run studio --instance ./src/billing.ts --read-only --no-open`   |

Studio prints the local URL on startup, supports read-only mode, and accepts `--no-open` to skip opening the browser.

## Launch options

| Flag                | Behavior                                |
| ------------------- | --------------------------------------- |
| `--instance <path>` | Path to the billing instance module     |
| `--read-only`       | Restrict the session to inspection      |
| `--no-open`         | Print the URL without opening a browser |
| `--port <number>`   | Select a port from 4983 through 4993    |
| `--help`            | Print command usage                     |

## Documentation

- [Launch Studio](https://beta.senly.dev/docs/studio/launch)
- [Local development](https://beta.senly.dev/docs/studio/local-workflow)
- [Access controls](https://beta.senly.dev/docs/studio/access)
- [Inspect webhook deliveries](https://beta.senly.dev/docs/studio/webhooks)
- [Troubleshooting](https://beta.senly.dev/docs/studio/troubleshooting)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/studio/LICENSE). © 2026 Senly.
