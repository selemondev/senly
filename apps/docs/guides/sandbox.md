# Test without moving money

The Senly sandbox simulates Daraja, USDC on EVM and Solana, and USDT on Tron. This first check requests the local EVM chain ID without connecting to a blockchain.

Ask before installing packages, writing a file or starting an experiment. Use a disposable directory with Node.js 24+ and no live environment files. Keep wallets, provider keys, cloud accounts, tunnels and production services out of the process. Allow dependency installation only as approved. Block external network access during the test.

| Manager | Install the local simulator                            |
| ------- | ------------------------------------------------------ |
| npm     | `npm install --save-exact @senlys/sandbox@{{version}}` |
| pnpm    | `pnpm add --save-exact @senlys/sandbox@{{version}}`    |
| Yarn    | `yarn add --exact @senlys/sandbox@{{version}}`         |
| Bun     | `bun add --exact @senlys/sandbox@{{version}}`          |

Save this example as `sandbox.mjs`. It sends the request to the in-memory handler and uses a local function to accept callbacks.

```js title="sandbox.mjs"
import assert from "node:assert/strict";

import { createSandbox } from "@senlys/sandbox";

const sandbox = createSandbox({
	deliver: async () => new Response(null, { status: 204 }),
});
try {
	const response = await sandbox.fetch(
		new Request("http://127.0.0.1:8989/evm", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "eth_chainId",
				params: [],
			}),
		}),
	);
	assert.equal(response.status, 200);
	const { result } = await response.json();
	assert.equal(result, "0x7a69");
	console.log(result);
} finally {
	sandbox.close();
}
```

Run **`node sandbox.mjs`** and look for `0x7a69`, the local chain ID 31337 in hexadecimal.

## Exercise the application

For [HTTP simulation](https://senly.dev/docs/{{api}}/sandbox.md), bind the sandbox to loopback and route all provider URLs, RPC clients and callback targets to isolated local services. The default callback sender makes real requests. Never accept a public callback URL or fall back to a remote network. Use synthetic customers, a local email sink, fresh test SQL and Redis, and `SENLY_TELEMETRY=0`.

For Daraja, use `254708000001` for success, `254708000004` for cancellation and `254708000010` for duplicate delivery. Check that the duplicate produces one settlement and the cancellation grants no access. Wait for `callbacksSettled()` before checking the callback log for delivery.

For billing time changes, use [test clocks](https://senly.dev/docs/{{api}}/test-clocks.md) only in development. Follow the installed version's setup. A local test does not verify live account eligibility, fees or network finality. Close the sandbox and application, stop isolated services and follow the approved cleanup plan.

## Try the team's pricing

If the approval includes a billing server, follow [the setup guide](https://senly.dev/docs/{{api}}.md) in a disposable workspace. Configure a development simulator and a local email sink. Use the [catalog](https://senly.dev/docs/{{api}}/catalog.md) to create one product and one price that match the approved billing model. Use a synthetic customer and the team's currency. Keep the team's credentials and actual records out of this environment.

Write down the expected total and access for one purchase before running it. For usage pricing, submit a known quantity and repeat the event with the same identifier. For recurring pricing, advance a test clock through one renewal. Check the invoice lines, payment status and entitlements against the prediction. Report the local result, any differences and how to stop the trial. Only the billing instance owns the catalog. The standalone simulator supplies payment responses.
