<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Sandbox</h1>

<p align="center">
  Local payment network simulation for billing infrastructure.
</p>

<p align="center">
  <a href="https://senly.dev/docs/sandbox">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/sandbox">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Sandbox provides a local simulation environment for developing
and testing payment integrations without connecting to live financial
networks or moving real funds.

It simulates mobile money and stablecoin payment networks, including
their transaction lifecycles, callbacks, failure scenarios, and
settlement behavior.

Developers can build, test, and validate financial workflows against
controlled environments without requiring live payment provider
accounts or external sandbox services.

## Features

- **Payment network simulation** — Simulate supported financial
  networks through local endpoints.
- **[Mobile money](https://senly.dev/docs/sandbox)** —
  Simulate M-PESA payment prompts, transactions, cancellations,
  payouts, and reversals.
- **Stablecoin simulation** — Simulate USDC transfers on EVM
  networks and Solana, and USDT transfers on Tron.
- **Blockchain finalization** — Simulate pending transactions,
  block progression, slot advancement, and transaction finality.
- **Deterministic scenarios** — Reproduce successful payments,
  insufficient funds, incorrect PINs, timeouts, and cancellations.
- **Callback simulation** — Test delayed, duplicate, missing,
  and retried payment notifications.
- **Network inspection** — Inspect simulated transactions,
  requests, callbacks, and wallet balances.
- **In-memory testing** — Run isolated payment simulations
  without binding a network port.
- **Local development** — Develop payment integrations without
  live credentials or real financial transactions.

## Supported Networks

| Network         | Asset or payment rail | Local endpoint                 |
| --------------- | --------------------- | ------------------------------ |
| M-PESA / Daraja | Mobile money          | `http://127.0.0.1:8989`        |
| EVM             | USDC                  | `http://127.0.0.1:8989/evm`    |
| Solana          | USDC                  | `http://127.0.0.1:8989/solana` |
| Tron            | USDT                  | `http://127.0.0.1:8989/tron`   |

Each simulated network exposes its corresponding local
integration endpoints and simulation controls.

## Architecture

```mermaid
graph TD
    A[Application] --> B[Senly Core]
    B --> C[Payment Integrations]

    C --> D[Senly Sandbox]

    D --> E[Daraja Simulator]
    D --> F[EVM Simulator]
    D --> G[Solana Simulator]
    D --> H[Tron Simulator]

    E --> I[Mobile Money Transactions]
    F --> J[Blockchain Transactions]
    G --> J
    H --> J

    D --> K[Simulation Controls]
    D --> L[Transaction Inspection]
    D --> M[Callback Delivery]
```

Applications interact with simulated payment endpoints through
their payment integrations, while Sandbox provides control over
transaction outcomes and network behavior.

## Getting Started

### Installation

Requires Node.js 24 or later, or Bun.

```sh
npm install -D @senlys/sandbox
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

```sh
# pnpm
pnpm add -D @senlys/sandbox

# Yarn
yarn add -D @senlys/sandbox

# Bun
bun add -D @senlys/sandbox
```

</details>

### Start the Sandbox

```sh
npx senly-sandbox
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

```sh
# pnpm
pnpm exec senly-sandbox

# Yarn
yarn senly-sandbox

# Bun
bun run senly-sandbox
```

</details>

The sandbox starts at `http://127.0.0.1:8989` and prints
local Daraja test credentials to the terminal.

### Configure Payment Integrations

[Register the providers](https://senly.dev/docs/payments#register-providers)
from `@senlys/provider` in `createSenly`. Set `mode: "test"` and use the
local endpoints for the networks under test. For Daraja, use the credentials
from the sandbox and set `DARAJA_CALLBACK_TOKEN_SECRET` to a private random
value.

`.env`

```dotenv
DARAJA_API_URL=http://127.0.0.1:8989
SENLY_EVM_LOCAL_RPC_URLS=http://127.0.0.1:8989/evm
SENLY_SOLANA_LOCAL_RPC_URLS=http://127.0.0.1:8989/solana
SENLY_TRON_NILE_API_URL=http://127.0.0.1:8989/tron
```

Follow the [sandbox documentation](https://senly.dev/docs/sandbox)
for complete provider configuration and simulation controls.

## Payment Scenarios

Financial infrastructure must account for more than successful
transactions.

Senly Sandbox provides controlled scenarios for testing how
applications respond to different payment outcomes.

| Scenario                         | Purpose                                                |
| -------------------------------- | ------------------------------------------------------ |
| Successful payment               | Validate payment completion and billing state updates. |
| Insufficient funds               | Test payment failure handling.                         |
| Customer cancellation            | Verify cancelled payment workflows.                    |
| Incorrect PIN                    | Test mobile money authentication failures.             |
| Delayed callback                 | Validate asynchronous payment processing.              |
| Duplicate callback               | Test idempotent payment handling.                      |
| Missing callback                 | Exercise payment reconciliation workflows.             |
| Pending blockchain transaction   | Verify behavior before transaction finality.           |
| Finalized blockchain transaction | Validate settlement and payment confirmation.          |

See the [test phone numbers](https://senly.dev/docs/sandbox#test-phone-numbers)
for deterministic M-PESA payment scenarios.

## Automated Testing

Sandbox can also run entirely in memory, allowing payment
integrations to be tested without starting a separate HTTP server.

```ts
import { createSandbox } from "@senlys/sandbox";

const sandbox = createSandbox();

try {
	const response = await sandbox.fetch(
		new Request("http://sandbox/sandbox/test-phone-numbers"),
	);

	console.log(await response.json());
	await sandbox.callbacksSettled();
} finally {
	sandbox.close();
}
```

This allows developers to incorporate payment simulation into
automated tests and integration testing workflows.

## Development Workflow

Senly Sandbox works alongside Senly CLI and Studio to provide
a local development environment for billing infrastructure.

```mermaid
graph LR
    A[Initialize with CLI] --> B[Build Billing Logic]
    B --> C[Simulate Payments]
    C --> D[Inspect with Studio]
    D --> E[Validate Behavior]
    E --> B
```

Developers can exercise payment integrations, inspect their
effects on billing records, and validate application behavior
before connecting to live financial networks.

## Security

Senly Sandbox is intended exclusively for local development
and testing.

- Keep the server bound to `127.0.0.1`.
- Do not expose the sandbox to public networks.
- Never configure production payment integrations to use
  sandbox endpoints.
- Use test credentials rather than production credentials.

The sandbox control API accepts unauthenticated requests.
Anyone with access to the server can manipulate simulated
transactions and network state.

Simulation does not replace testing against actual provider
environments or validating production payment integrations.

## Related Packages

| Package                         | Description                                                        |
| ------------------------------- | ------------------------------------------------------------------ |
| [Core](../senly)                | Programmable billing engine and payment integrations.              |
| [CLI](../cli)                   | Project initialization, diagnostics, and payment event simulation. |
| [Studio](../studio)             | Inspection of billing records, transactions, and background jobs.  |
| [State Machines](../machines)   | Financial resource lifecycle and transition rules.                 |
| [Webhooks](../webhooks)         | Webhook signing, verification, and event deduplication.            |
| [Billing Core](../billing-core) | Shared billing behavior and wallet integrations.                   |

## Documentation

- [Sandbox Overview](https://senly.dev/docs/sandbox)
- [Test Phone Numbers](https://senly.dev/docs/sandbox#test-phone-numbers)
- [Test Clocks](https://senly.dev/docs/test-clocks)
- [Payment Triggers](https://senly.dev/docs/cli/trigger)
- [Webhook Testing](https://senly.dev/docs/cli/local-webhooks)
- [Payment Integrations](https://senly.dev/docs/payments)

## Contributing

Contributions are welcome. Follow the
[contributing guide](../../CONTRIBUTING.md) to get started.

[Report an Issue](https://github.com/selemondev/senly/issues) ·
[Discussions](https://github.com/selemondev/senly/discussions)

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
