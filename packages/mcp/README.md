<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly MCP</h1>

<p align="center">
  Senly documentation and billing tools in your code editor.
</p>

<p align="center">
  <a href="https://senly.dev/docs/mcp/installation">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/mcp">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly MCP brings billing documentation and tools to editors that support the Model Context Protocol.

## Features

- **[API search](https://senly.dev/docs/mcp/api-discovery)** · Find billing operations by name or topic.
- **[Documentation](https://senly.dev/docs/mcp/resources-and-prompts)** · Read setup guides and look up error codes in the editor.
- **[Connections](https://senly.dev/docs/mcp/streamable-http)** · Use a local server or connect over HTTP.
- **[Permissions](https://senly.dev/docs/mcp/policy-and-proxy)** · Limit access to read-only tasks or allow changes.

## Getting Started

### Installation

Use Node.js 24 or later, or Bun. Keep credentials and database URLs out of editor configuration.

```sh
npm install -D @senlys/mcp@next
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm add -D @senlys/mcp@next`
- Yarn · `yarn add -D @senlys/mcp@next`
- Bun · `bun add -D @senlys/mcp@next`

</details>

### Basic Usage

Start the server in read-only mode.

```sh
npx senly-mcp --mode read-only
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm exec senly-mcp --mode read-only`
- Yarn · `yarn senly-mcp --mode read-only`
- Bun · `bun run senly-mcp --mode read-only`

</details>

## Contributing

Contributions are welcome. [Report a bug or request a feature](https://github.com/selemondev/senly/issues).

To change code or docs, follow the [contributing guide](https://github.com/selemondev/senly/blob/dev/CONTRIBUTING.md) and open a pull request against `dev`.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
