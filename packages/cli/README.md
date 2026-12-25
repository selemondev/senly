<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly CLI</h1>

<p align="center">
  Set up and test Senly from the terminal.
</p>

<p align="center">
  <a href="https://senly.dev/docs/cli/installation">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/cli">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly CLI sets up billing in new and existing TypeScript projects.

## Features

- **[Project setup](https://senly.dev/docs/cli/init)** · Detect the framework and package manager that your project uses.
- **[Diagnostics](https://senly.dev/docs/cli/doctor)** · Find missing configuration and failed connections to the database or Redis.
- **[Migrations](https://senly.dev/docs/cli/migrate)** · Review the SQL before you update your database.
- **[Local webhooks](https://senly.dev/docs/cli/listen)** · Forward events to an app on your computer.
- **[Test payments](https://senly.dev/docs/cli/trigger)** · Simulate M-PESA and stablecoin payments during development.

## Getting Started

### Installation

Use Node.js 24 or later, or Bun. Start in your project folder.

```sh
npm install -D @senlys/cli@next
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm add -D @senlys/cli@next`
- Yarn · `yarn add -D @senlys/cli@next`
- Bun · `bun add -D @senlys/cli@next`

</details>

### Basic Usage

Preview the files Senly will add to your project.

```sh
npx senly init --dry-run --no-migrate
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm exec senly init --dry-run --no-migrate`
- Yarn · `yarn senly init --dry-run --no-migrate`
- Bun · `bun run senly init --dry-run --no-migrate`

</details>

## Contributing

Contributions are welcome. [Report a bug or request a feature](https://github.com/selemondev/senly/issues).

To change code or docs, follow the [contributing guide](https://github.com/selemondev/senly/blob/dev/CONTRIBUTING.md) and open a pull request against `dev`.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
