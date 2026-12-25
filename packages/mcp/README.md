<p align="center">
  <a href="https://senly.dev"><img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly MCP</h1>

<p align="center">
  Expose documentation search, API discovery, error lookup, and policy-gated billing tools to code editors over the Model Context Protocol.
</p>

<p align="center">
  <a href="https://senly.dev/docs/mcp/installation"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/mcp">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

MCP supports `stdio` and `http` transports with `read-only`, `dev`, and `operate` execution modes.

## Requirements

MCP requires Node.js `24` or later, or Bun.

## Quick start

| Package manager | Install                           | Run                   |
| --------------- | --------------------------------- | --------------------- |
| npm             | `npm install -D @senlys/mcp@next` | `npx senly-mcp`       |
| pnpm            | `pnpm add -D @senlys/mcp@next`    | `pnpm exec senly-mcp` |
| Yarn            | `yarn add -D @senlys/mcp@next`    | `yarn senly-mcp`      |
| Bun             | `bun add -D @senlys/mcp@next`     | `bun run senly-mcp`   |

Calling `senly-mcp` without flags starts the server over `stdio`.

## Connect an editor client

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

## Server flags

| Flag          | Values                           |
| ------------- | -------------------------------- |
| `--transport` | `stdio` (default) or `http`      |
| `--mode`      | `read-only`, `dev`, or `operate` |
| `--host`      | HTTP host, default `127.0.0.1`   |
| `--port`      | HTTP port, default `3845`        |
| `--path`      | HTTP path, default `/mcp`        |

If `--transport` is set to `http`, the server listens on `http://127.0.0.1:3845/mcp` unless `--host`, `--port`, or `--path` overrides the default.

## Documentation

- [Editor configuration](https://senly.dev/docs/mcp/installation)
- [API discovery](https://senly.dev/docs/mcp/api-discovery)
- [Resources and prompts](https://senly.dev/docs/mcp/resources-and-prompts)
- [Streamable HTTP](https://senly.dev/docs/mcp/streamable-http)
- [Execution policy](https://senly.dev/docs/mcp/policy-and-proxy)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/mcp/LICENSE). © 2026 Senly.
