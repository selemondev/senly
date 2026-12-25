<p align="center">
  <a href="https://senly.dev"><img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Sandbox</h1>

<p align="center">
  Simulate local Daraja mobile money payments, USDC transfers on EVM and Solana, and USDT transfers on Tron.
</p>

<p align="center">
  <a href="https://senly.dev/docs/sandbox"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/sandbox">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

Sandbox starts a local HTTP server on loopback for testing Daraja payment flows and six-decimal stablecoin transfers without moving real money. Senly records simulated USDC on EVM and Solana and USDT on Tron in USD at parity without currency conversion.

## Requirements

Sandbox requires Node.js `24` or later, or Bun.

## Quick start

Keep the server bound to `127.0.0.1` on loopback only. The control API accepts unauthenticated requests.

| Package manager | Install                               | Run                       |
| --------------- | ------------------------------------- | ------------------------- |
| npm             | `npm install -D @senlys/sandbox@next` | `npx senly-sandbox`       |
| pnpm            | `pnpm add -D @senlys/sandbox@next`    | `pnpm exec senly-sandbox` |
| Yarn            | `yarn add -D @senlys/sandbox@next`    | `yarn senly-sandbox`      |
| Bun             | `bun add -D @senlys/sandbox@next`     | `bun run senly-sandbox`   |

Starting the server opens `http://127.0.0.1:8989` and prints test Daraja credentials to the terminal.

Configure the application environment variables to point at the local endpoints.

`.env`

```dotenv
DARAJA_API_URL=http://127.0.0.1:8989
SENLY_EVM_LOCAL_RPC_URLS=http://127.0.0.1:8989/evm
SENLY_SOLANA_LOCAL_RPC_URLS=http://127.0.0.1:8989/solana
SENLY_TRON_NILE_API_URL=http://127.0.0.1:8989/tron
```

Senly routes local Daraja, EVM, Solana, and Tron requests to Sandbox instead of external networks.

## Local endpoints

| Network | Asset or rail | Base URL                       |
| ------- | ------------- | ------------------------------ |
| Daraja  | Mobile money  | `http://127.0.0.1:8989`        |
| EVM     | `USDC`        | `http://127.0.0.1:8989/evm`    |
| Solana  | `USDC`        | `http://127.0.0.1:8989/solana` |
| Tron    | `USDT`        | `http://127.0.0.1:8989/tron`   |

## Stablecoin transfers

Each example creates one simulated transfer with `amountBaseUnits` set to `"1000000"`. That integer equals one token unit for six-decimal assets. Set `finalized` to `false`, advance blocks or slots, and inspect the updated state through `GET /sandbox/{network}/transfers`.

### USDC on EVM

`evm-transfer.sh`

```sh
curl -fsS http://127.0.0.1:8989/sandbox/evm/transfer \
  -H 'Content-Type: application/json' \
  -d '{"to":"0x70997970C51812dc3A010C7d01b50e0d17dc79C8","amountBaseUnits":"1000000","finalized":false}'

curl -fsS http://127.0.0.1:8989/sandbox/evm/advance-blocks \
  -H 'Content-Type: application/json' \
  -d '{"count":1,"finalize":true}'

curl -fsS http://127.0.0.1:8989/sandbox/evm/transfers
```

The first request records a pending USDC transfer, the second request advances one block and marks the transfer finalized, and the third request returns the EVM transfers as JSON.

### USDC on Solana

`solana-transfer.sh`

```sh
curl -fsS http://127.0.0.1:8989/sandbox/solana/transfer \
  -H 'Content-Type: application/json' \
  -d '{"to":"7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU","amountBaseUnits":"1000000","finalized":false}'

curl -fsS http://127.0.0.1:8989/sandbox/solana/advance-slots \
  -H 'Content-Type: application/json' \
  -d '{"count":1,"finalize":true}'

curl -fsS http://127.0.0.1:8989/sandbox/solana/transfers
```

The first request records a pending USDC transfer, the second request advances one slot and marks the transfer finalized, and the third request returns the Solana transfers as JSON.

### USDT on Tron

`tron-transfer.sh`

```sh
curl -fsS http://127.0.0.1:8989/sandbox/tron/transfer \
  -H 'Content-Type: application/json' \
  -d '{"to":"TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE","amountBaseUnits":"1000000","finalized":false}'

curl -fsS http://127.0.0.1:8989/sandbox/tron/advance-blocks \
  -H 'Content-Type: application/json' \
  -d '{"count":1,"finalize":true}'

curl -fsS http://127.0.0.1:8989/sandbox/tron/transfers
```

The first request records a pending USDT transfer, the second request advances one block and marks the transfer finalized, and the third request returns the Tron transfers as JSON.

## Daraja payments

Set `DARAJA_API_URL` to `http://127.0.0.1:8989` and authenticate with the test credentials printed at startup. Each test phone number selects a deterministic prompt outcome.

`daraja-prompts.sh`

```sh
curl -fsS http://127.0.0.1:8989/sandbox/test-phone-numbers
curl -fsS http://127.0.0.1:8989/sandbox/prompts
```

The first request returns the test phone scenarios as JSON, and the second request returns all recorded prompts and their current statuses.

| Test phone     | Scenario              | Result code |
| -------------- | --------------------- | ----------- |
| `254708000000` | `interactive`         | Manual      |
| `254708000001` | `success`             | 0           |
| `254708000002` | `insufficient_funds`  | 1           |
| `254708000003` | `no_response`         | 1037        |
| `254708000004` | `cancelled`           | 1032        |
| `254708000005` | `wrong_pin`           | 2001        |
| `254708000006` | `subscriber_locked`   | 1001        |
| `254708000007` | `transaction_expired` | 1019        |
| `254708000008` | `push_failed`         | 1025        |
| `254708000009` | `slow_success`        | 0           |
| `254708000010` | `duplicate_callback`  | 0           |
| `254708000011` | `lost_callback`       | 0           |

Sandbox also exposes Daraja endpoints for C2B payments, B2C payouts, reversals, transaction status queries, and local wallet balances.

## Sandbox controls

| Request                                | Effect                                       |
| -------------------------------------- | -------------------------------------------- |
| `GET /sandbox/requests`                | Return recent requests and validation errors |
| `GET /sandbox/callbacks`               | Return callback deliveries and retries       |
| `POST /sandbox/prompts/{id}/approve`   | Approve a pending prompt                     |
| `POST /sandbox/prompts/{id}/cancel`    | Cancel a pending prompt                      |
| `POST /sandbox/prompts/{id}/wrong-pin` | Simulate an incorrect PIN                    |
| `POST /sandbox/prompts/{id}/timeout`   | Simulate a timeout                           |
| `GET /sandbox/ledger`                  | Return simulated Daraja transactions         |
| `GET /sandbox/wallets`                 | Return local wallet balances                 |

Send `POST /sandbox/reset` to clear state, callbacks, and the request log across every network. Issued OAuth tokens remain valid.

## In-memory tests

Call `createSandbox` to start an in-memory instance without binding a port. Wait for `callbacksSettled` before calling `close`.

`sandbox.test.ts`

```ts
import { createSandbox } from "@senlys/sandbox";

const sandbox = createSandbox();
try {
	const request = new Request("http://sandbox/sandbox/test-phone-numbers");
	const response = await sandbox.fetch(request);
	console.log(await response.json());
	await sandbox.callbacksSettled();
} finally {
	sandbox.close();
}
```

The script prints the JSON test phone scenarios from the in-memory sandbox, drains pending callbacks, and closes the instance.

## Documentation

- [Local sandbox](https://senly.dev/docs/sandbox)
- [Test clocks](https://senly.dev/docs/test-clocks)
- [Webhook testing](https://senly.dev/docs/cli/local-webhooks)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/sandbox/LICENSE). © 2026 Senly.
