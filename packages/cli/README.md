<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly CLI</h1>

<p align="center">
  Set up and test billing from the terminal.
</p>

<p align="center">
  <a href="https://senly.dev/docs/cli/installation">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/cli">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly CLI helps you add billing to a TypeScript project. You can preview file changes, apply database migrations, and test payments locally.

## Features

- **[Project setup](https://senly.dev/docs/cli/init)** · Preview the files and packages that Senly will add to your project.
- **[Project settings](https://senly.dev/docs/cli/doctor)** · Find missing settings and database connection problems.
- **[Database migrations](https://senly.dev/docs/cli/migrate)** · Preview SQL migrations and apply database changes.
- **[Local webhooks](https://senly.dev/docs/cli/listen)** · Listen for and forward webhook deliveries during development.
- **[Simulated payments](https://senly.dev/docs/cli/trigger)** · Trigger local M-PESA and stablecoin events in development.

## Getting Started

Use Node.js 24 or later, or Bun. In a project folder with `package.json`, install the CLI and preview the setup.

```sh
npm install -D @senlys/cli@next
npx senly init --dry-run --no-migrate
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm add -D @senlys/cli@next && pnpm exec senly init --dry-run --no-migrate`
- Yarn · `yarn add -D @senlys/cli@next && yarn senly init --dry-run --no-migrate`
- Bun · `bun add -D @senlys/cli@next && bun run senly init --dry-run --no-migrate`

</details>

The second command shows the proposed changes without writing files or changing the database. Read the [setup guide](https://senly.dev/docs/cli/init) before applying them.

## Contributing

Open an [issue](https://github.com/selemondev/senly/issues) to report a bug or request a feature.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
