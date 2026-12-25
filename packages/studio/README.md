<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Studio</h1>

<p align="center">
  Browse local Senly billing data and webhooks during development.
</p>

<p align="center">
  <a href="https://senly.dev/docs/studio/launch">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/studio">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Studio is a local dashboard for your billing data. You can look up a customer, review invoices, and inspect failed webhook deliveries.

## Features

- **[Billing records](https://senly.dev/docs/studio/local-workflow)** · Inspect customers, subscriptions, invoices, test clocks, and background jobs.
- **[Webhook deliveries](https://senly.dev/docs/studio/webhooks)** · Review webhook deliveries from your local billing instance.
- **[Read-only mode](https://senly.dev/docs/studio/access)** · Use `--read-only` to inspect data without changing database records.
- **[Test clocks](https://senly.dev/docs/studio/local-workflow)** · Inspect test clocks during local development.

## Getting Started

Use Node.js 24 or later, or Bun. Make sure `./src/billing.ts` exports a configured `billing` instance.

```sh
npm install -D @senlys/studio@next
NODE_ENV=development npx studio --instance ./src/billing.ts --read-only --no-open
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm add -D @senlys/studio@next && NODE_ENV=development pnpm exec studio --instance ./src/billing.ts --read-only --no-open`
- Yarn · `yarn add -D @senlys/studio@next && NODE_ENV=development yarn studio --instance ./src/billing.ts --read-only --no-open`
- Bun · `bun add -D @senlys/studio@next && NODE_ENV=development bun run studio --instance ./src/billing.ts --read-only --no-open`

</details>

Open the URL that Studio prints in the terminal. The command above starts Studio in read-only mode. See the [launch guide](https://senly.dev/docs/studio/launch) for other options.

## Contributing

Open an [issue](https://github.com/selemondev/senly/issues) to report a bug or request a feature.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
