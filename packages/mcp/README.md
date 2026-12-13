<p align="center">
  <a href="https://beta.senly.dev"><img src="https://beta.senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly MCP</h1>

<p align="center">
  Expose documentation search, API discovery, error lookup, and policy-gated billing tools to code editors over the Model Context Protocol.
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs/mcp/installation"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/mcp">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

## Quick start

MCP requires Node.js 24 or later (or Bun). Deno is not supported.

| Package manager | Install                           |
| --------------- | --------------------------------- |
| `npm`           | `npm install -D @senlys/mcp@next` |
| `pnpm`          | `pnpm add -D @senlys/mcp@next`    |
| `Yarn`          | `yarn add -D @senlys/mcp@next`    |
| `Bun`           | `bun add -D @senlys/mcp@next`     |

## Connect an editor client

Register the server over `stdio` in read-only mode inside the editor configuration.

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

Call the discovery and error tools to inspect endpoints and error codes while read-only mode blocks writes. Keep credentials, API keys, and database URLs out of workspace configuration files, and store only launch arguments.

## Server flags

| Flag          | Values                           |
| ------------- | -------------------------------- |
| `--transport` | `stdio` (default) or `http`      |
| `--mode`      | `read-only`, `dev`, or `operate` |
| `--host`      | HTTP host, default `127.0.0.1`   |
| `--port`      | HTTP port, default `3845`        |
| `--path`      | HTTP path, default `/mcp`        |

## Documentation

- [Editor configuration](https://beta.senly.dev/docs/mcp/installation)
- [API discovery](https://beta.senly.dev/docs/mcp/api-discovery)
- [Resources and prompts](https://beta.senly.dev/docs/mcp/resources-and-prompts)
- [Streamable HTTP](https://beta.senly.dev/docs/mcp/streamable-http)
- [Execution policy](https://beta.senly.dev/docs/mcp/policy-and-proxy)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/mcp/LICENSE). © 2026 Senly.
