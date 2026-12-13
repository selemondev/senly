<p align="center">
  <a href="https://beta.senly.dev"><img src="https://beta.senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Studio</h1>

<p align="center">
  Inspect local billing records in a browser during development.
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs/studio/launch"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/studio"><strong>Source</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new"><strong>Report a bug</strong></a>
</p>

`@senlys/studio` · Node.js 24+

## Inspect local billing data

Start the local server in read-only mode against the project billing instance without opening a browser tab.

| Package manager | Install                              | Run                                                                  |
| --------------- | ------------------------------------ | -------------------------------------------------------------------- |
| `npm`           | `npm install -D @senlys/studio@next` | `npx studio --instance ./src/billing.ts --read-only --no-open`       |
| `pnpm`          | `pnpm add -D @senlys/studio@next`    | `pnpm exec studio --instance ./src/billing.ts --read-only --no-open` |
| `Yarn`          | `yarn add -D @senlys/studio@next`    | `yarn studio --instance ./src/billing.ts --read-only --no-open`      |
| `Bun`           | `bun add -D @senlys/studio@next`     | `bun run studio --instance ./src/billing.ts --read-only --no-open`   |

Studio prints the local URL on startup, supports read-only mode and accepts `--no-open` to skip launching the browser.

## Launch options

| Option              | Behavior                                |
| ------------------- | --------------------------------------- |
| `--instance <path>` | Path to the billing instance module     |
| `--read-only`       | Restrict the session to inspection      |
| `--no-open`         | Print the URL without opening a browser |
| `--port <number>`   | Select a port from 4983 through 4993    |
| `--help`            | Print the command usage                 |

## Documentation

- [Launch Studio](https://beta.senly.dev/docs/studio/launch)
- [Local development](https://beta.senly.dev/docs/studio/local-workflow)
- [Access controls](https://beta.senly.dev/docs/studio/access)
- [Inspect webhook deliveries](https://beta.senly.dev/docs/studio/webhooks)
- [Troubleshooting](https://beta.senly.dev/docs/studio/troubleshooting)

## License

[MIT](https://github.com/selemondev/senly/blob/dev/packages/studio/LICENSE)
