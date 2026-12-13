<p align="center">
  <a href="https://beta.senly.dev"><img src="https://beta.senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly MCP</h1>

<p align="center">
  Expose Senly API discovery and error definitions to code editors over the Model Context Protocol.
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs/mcp/installation"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/mcp"><strong>Source</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new"><strong>Report a bug</strong></a>
</p>

`@senlys/mcp` · Node.js 24+

## Quick start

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

Call the discovery and error tools to inspect endpoints and error codes while read-only mode blocks writes.

Keep credentials, API keys, and database URLs out of workspace MCP files, and store only launch arguments.

## Server options

| Flag          | Values                          |
| ------------- | ------------------------------- |
| `--transport` | `stdio` (default) or `http`     |
| `--mode`      | `read-only`, `dev` or `operate` |
| `--host`      | HTTP host, default `127.0.0.1`  |
| `--port`      | HTTP port, default `3845`       |
| `--path`      | HTTP path, default `/mcp`       |

## Documentation

- [Editor configuration](https://beta.senly.dev/docs/mcp/installation)
- [API discovery](https://beta.senly.dev/docs/mcp/api-discovery)
- [Resources and prompts](https://beta.senly.dev/docs/mcp/resources-and-prompts)
- [Streamable HTTP](https://beta.senly.dev/docs/mcp/streamable-http)
- [Execution policy](https://beta.senly.dev/docs/mcp/policy-and-proxy)

## License

[MIT](https://github.com/selemondev/senly/blob/dev/packages/senly/LICENSE)
