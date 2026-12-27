<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly MCP</h1>

<p align="center">
  Agent-accessible tooling and knowledge for billing infrastructure.
</p>

<p align="center">
  <a href="https://senly.dev/docs/mcp/installation">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/mcp">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly MCP provides a Model Context Protocol server that exposes
Senly's documentation, API contracts, and billing tools to AI agents,
code editors, and other MCP-compatible clients.

It enables agents to discover billing operations, understand
framework conventions, retrieve implementation guidance, and
interact with billing infrastructure through explicit permissions.

Rather than relying exclusively on a model's existing knowledge,
Senly MCP gives agents access to the framework's own documentation
and API definitions.

## Features

- **[API discovery](https://senly.dev/docs/mcp/api-discovery)** —
  Discover billing operations by name, domain, or functionality.
- **Documentation access** — Retrieve configuration guides,
  implementation examples, and error references.
- **[Resources and prompts](https://senly.dev/docs/mcp/resources-and-prompts)** —
  Access framework-specific knowledge and reusable development guidance.
- **Agent-assisted development** — Help agents understand and
  integrate Senly within existing applications.
- **Local and remote connections** — Run locally or connect
  through [Streamable HTTP](https://senly.dev/docs/mcp/streamable-http).
- **[Policy-based access](https://senly.dev/docs/mcp/policy-and-proxy)** —
  Restrict available operations through explicit access policies.
- **Read-only mode** — Explore billing infrastructure without
  permitting mutations.

## Architecture

```mermaid
graph TD
    A[Code Editors] --> D[Model Context Protocol]
    B[AI Agents] --> D
    C[MCP Clients] --> D

    D --> E[Senly MCP]

    E --> F[Documentation]
    E --> G[API Discovery]
    E --> H[Resources and Prompts]
    E --> I[Access Policies]

    I --> J[Billing Operations]
    J --> K[Senly Core]
```

Senly MCP provides a controlled interface between agents and
the Senly ecosystem. Applications retain ownership of their
billing infrastructure and determine which operations agents
are permitted to perform.

## Use Cases

| Use Case            | Description                                                                          |
| ------------------- | ------------------------------------------------------------------------------------ |
| Integration         | Discover the APIs and configuration required to integrate Senly into an application. |
| Development         | Retrieve implementation guidance while building billing functionality.               |
| Diagnostics         | Interpret error codes and investigate billing-related issues.                        |
| API exploration     | Discover available operations and their contracts.                                   |
| Agent workflows     | Interact with billing infrastructure through explicitly permitted tools.             |
| Knowledge discovery | Retrieve framework-specific documentation and conventions.                           |

## Getting Started

### Installation

Requires Node.js 24 or later, or Bun.

```sh
npm install -D @senlys/mcp
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

```sh
# pnpm
pnpm add -D @senlys/mcp

# Yarn
yarn add -D @senlys/mcp

# Bun
bun add -D @senlys/mcp
```

</details>

### Basic Usage

Start the MCP server in read-only mode.

```sh
npx senly-mcp --mode read-only
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

```sh
# pnpm
pnpm exec senly-mcp --mode read-only

# Yarn
yarn senly-mcp --mode read-only

# Bun
bun run senly-mcp --mode read-only
```

</details>

Connect your MCP-compatible client by following the
[installation guide](https://senly.dev/docs/mcp/installation).

## Transport

Senly MCP supports local and remote communication.

| Transport                                                     | Description                                       |
| ------------------------------------------------------------- | ------------------------------------------------- |
| Standard I/O                                                  | Local communication with editors and MCP clients. |
| [Streamable HTTP](https://senly.dev/docs/mcp/streamable-http) | Remote communication over HTTP.                   |

Choose the transport appropriate for your development environment
and deployment requirements.

## Security and Permissions

Access to financial infrastructure should be explicit and controlled.

Senly MCP provides policy-based controls for determining which
operations a connected client can perform.

- Prefer read-only access for documentation, exploration, and diagnostics.
- Grant mutation permissions only when required by the intended workflow.
- Keep credentials, private keys, and database connection strings out
  of editor configuration.
- Restrict remote access according to your application's security
  requirements.

See [Policy and Proxy](https://senly.dev/docs/mcp/policy-and-proxy)
for access configuration and operational boundaries.

## Related Packages

| Package               | Description                                          |
| --------------------- | ---------------------------------------------------- |
| [Core](../senly)      | Programmable billing engine and API contracts.       |
| [CLI](../cli)         | Project initialization, migrations, and diagnostics. |
| [Schema](../schema)   | Extensible database definitions and SQL generation.  |
| [Studio](../studio)   | Browser-based inspection of billing infrastructure.  |
| [Errors](../errors)   | Structured error contracts and error references.     |
| [Sandbox](../sandbox) | Local financial network simulation.                  |

## Documentation

- [MCP Overview](https://senly.dev/docs/mcp)
- [Installation](https://senly.dev/docs/mcp/installation)
- [API Discovery](https://senly.dev/docs/mcp/api-discovery)
- [Resources and Prompts](https://senly.dev/docs/mcp/resources-and-prompts)
- [Streamable HTTP](https://senly.dev/docs/mcp/streamable-http)
- [Policy and Proxy](https://senly.dev/docs/mcp/policy-and-proxy)

## Contributing

Contributions are welcome. Follow the
[contributing guide](../../CONTRIBUTING.md) to get started.

[Report an Issue](https://github.com/selemondev/senly/issues) ·
[Discussions](https://github.com/selemondev/senly/discussions)

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
