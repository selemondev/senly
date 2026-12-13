<p align="center">
  <a href="https://beta.senly.dev"><img src="https://beta.senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Sandbox</h1>

<p align="center">
  Senly Sandbox simulates local Daraja mobile payments, USDC transfers on EVM and Solana and USDT transfers on Tron.
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs/sandbox"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/sandbox"><strong>Source</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new"><strong>Report a bug</strong></a>
</p>

`@senlys/sandbox`

## Local endpoints

| Network | Simulation   | Base URL                       |
| ------- | ------------ | ------------------------------ |
| Daraja  | Mobile money | `http://127.0.0.1:8989`        |
| EVM     | USDC         | `http://127.0.0.1:8989/evm`    |
| Solana  | USDC         | `http://127.0.0.1:8989/solana` |
| Tron    | USDT         | `http://127.0.0.1:8989/tron`   |

## Quick start

Start the default server on `127.0.0.1` at port `8989`. The CLI prints the test settings on startup. Keep the unauthenticated control API on loopback only.

| Package manager | Install                               | Run                       |
| --------------- | ------------------------------------- | ------------------------- |
| `npm`           | `npm install -D @senlys/sandbox@next` | `npx senly-sandbox`       |
| `pnpm`          | `pnpm add -D @senlys/sandbox@next`    | `pnpm exec senly-sandbox` |
| `Yarn`          | `yarn add -D @senlys/sandbox@next`    | `yarn senly-sandbox`      |
| `Bun`           | `bun add -D @senlys/sandbox@next`     | `bun run senly-sandbox`   |

```dotenv
DARAJA_API_URL=http://127.0.0.1:8989
SENLY_EVM_LOCAL_RPC_URLS=http://127.0.0.1:8989/evm
SENLY_SOLANA_LOCAL_RPC_URLS=http://127.0.0.1:8989/solana
SENLY_TRON_NILE_API_URL=http://127.0.0.1:8989/tron
```

## Stablecoin transfers

Each curl example creates one simulated transfer with a string `amountBaseUnits` value of `1000000` in token base units, equal to one unit for the default six-decimal tokens. No real funds move.

Set `finalized` to `false`, advance blocks or slots and confirm the updated state with `GET /sandbox/{network}/transfers`.

### USDC on EVM

```sh
curl -fsS http://127.0.0.1:8989/sandbox/evm/transfer \
  -H 'Content-Type: application/json' \
  -d '{"to":"0x70997970C51812dc3A010C7d01b50e0d17dc79C8","amountBaseUnits":"1000000","finalized":false}'

curl -fsS http://127.0.0.1:8989/sandbox/evm/advance-blocks \
  -H 'Content-Type: application/json' \
  -d '{"count":1,"finalize":true}'

curl -fsS http://127.0.0.1:8989/sandbox/evm/transfers
```

### USDC on Solana

```sh
curl -fsS http://127.0.0.1:8989/sandbox/solana/transfer \
  -H 'Content-Type: application/json' \
  -d '{"to":"7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU","amountBaseUnits":"1000000","finalized":false}'

curl -fsS http://127.0.0.1:8989/sandbox/solana/advance-slots \
  -H 'Content-Type: application/json' \
  -d '{"count":1,"finalize":true}'

curl -fsS http://127.0.0.1:8989/sandbox/solana/transfers
```

### USDT on Tron

```sh
curl -fsS http://127.0.0.1:8989/sandbox/tron/transfer \
  -H 'Content-Type: application/json' \
  -d '{"to":"TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE","amountBaseUnits":"1000000","finalized":false}'

curl -fsS http://127.0.0.1:8989/sandbox/tron/advance-blocks \
  -H 'Content-Type: application/json' \
  -d '{"count":1,"finalize":true}'

curl -fsS http://127.0.0.1:8989/sandbox/tron/transfers
```

## Daraja payments

Set `DARAJA_API_URL` to the sandbox address and use the printed test credentials. Test phone numbers determine the prompt results.

```sh
curl -fsS http://127.0.0.1:8989/sandbox/test-phone-numbers
curl -fsS http://127.0.0.1:8989/sandbox/prompts
```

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

Additional sandbox controls cover Daraja C2B simulations, B2C payouts, reversals, transaction status queries and wallet balances.

## Sandbox controls

| Request                                | Effect                                |
| -------------------------------------- | ------------------------------------- |
| `GET /sandbox/requests`                | Recent requests and validation errors |
| `GET /sandbox/callbacks`               | Callback deliveries and retries       |
| `POST /sandbox/prompts/{id}/approve`   | Approve a pending prompt              |
| `POST /sandbox/prompts/{id}/cancel`    | Cancel a pending prompt               |
| `POST /sandbox/prompts/{id}/wrong-pin` | Simulate an incorrect PIN             |
| `POST /sandbox/prompts/{id}/timeout`   | Simulate a timeout                    |
| `GET /sandbox/ledger`                  | Simulated Daraja transactions         |
| `GET /sandbox/wallets`                 | Local wallet balances                 |

`POST /sandbox/reset` clears state, callbacks and the request log for every network and leaves issued OAuth tokens valid.

## In-memory tests

Call `createSandbox` to run an in-memory sandbox without a listening port, and await `callbacksSettled` before calling `close`.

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

## Documentation

- [Local sandbox](https://beta.senly.dev/docs/sandbox)
- [Test clocks](https://beta.senly.dev/docs/test-clocks)
- [Webhook testing](https://beta.senly.dev/docs/cli/local-webhooks)

## License

[MIT](https://github.com/selemondev/senly/blob/dev/packages/sandbox/LICENSE)
