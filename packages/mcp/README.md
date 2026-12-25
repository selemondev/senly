<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly MCP</h1>

<p align="center">
  Connect Senly billing tools and docs to your code editor.
</p>

<p align="center">
  <a href="https://senly.dev/docs/mcp/installation">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/mcp">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly MCP connects editors that support the Model Context Protocol to Senly. Search the docs, find an API endpoint, or look up an error code without leaving your editor.

## Features

- **[API discovery](https://senly.dev/docs/mcp/api-discovery)** · Discover Senly APIs and look up error details directly in your editor.
- **[Documentation](https://senly.dev/docs/mcp/resources-and-prompts)** · Read guides and use prompts from the editor.
- **[Streamable HTTP](https://senly.dev/docs/mcp/streamable-http)** · Use `stdio` by default or serve HTTP with `--transport` set to `http`.
- **[Execution policy](https://senly.dev/docs/mcp/policy-and-proxy)** · Choose `read-only`, `dev`, or `operate` mode to control write access.

## Getting Started

You need Node.js 24 or later, or Bun. Keep credentials, API keys, and database URLs out of editor configuration files.

```sh
npm install -D @senlys/mcp@next
npx senly-mcp
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm add -D @senlys/mcp@next && pnpm exec senly-mcp`
- Yarn · `yarn add -D @senlys/mcp@next && yarn senly-mcp`
- Bun · `bun add -D @senlys/mcp@next && bun run senly-mcp`

</details>

By default, the server communicates over standard input and output. See the [editor setup guide](https://senly.dev/docs/mcp/installation) to connect in read-only mode.

<details>
<summary>Connect an editor client</summary>

Keep credentials, API keys, and database URLs out of workspace configuration files. Store only launch arguments in the editor configuration.

Register the server over `stdio` in `read-only` mode.

`mcp.json`

```json
{
	"mcpServers": {
		"senly": {
			"command": "node",
			"args": [
				"./node_modules/@senlys/mcp/dist/cli.js",
				"--transport",
				"stdio",
				"--mode",
				"read-only"
			]
		}
	}
}
```

The editor starts the local MCP process with documentation search, API discovery, and error lookup tools active. In `read-only` mode, the server rejects write operations.

</details>

## Contributing

Open an [issue](https://github.com/selemondev/senly/issues) to report a bug or request a feature.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
