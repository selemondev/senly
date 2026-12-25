<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Sandbox</h1>

<p align="center">
  Simulate Daraja mobile money and stablecoin payments locally.
</p>

<p align="center">
  <a href="https://senly.dev/docs/sandbox">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/sandbox">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Sandbox lets you test payments without moving real money. Simulate M-PESA prompts, USDC transfers on EVM networks and Solana, or USDT transfers on Tron.

## Features

- **[Daraja prompts](https://senly.dev/docs/sandbox)** · Simulate mobile money prompts, payouts, and reversals with test phone numbers.
- **[Stablecoin transfers](https://senly.dev/docs/sandbox)** · Create simulated USDC and USDT transfers and advance blocks or slots.
- **[Callback controls](https://senly.dev/docs/cli/local-webhooks)** · Inspect requests and callback retries, approve prompts, or reset state.
- **[In-memory tests](https://senly.dev/docs/sandbox)** · Start an in-memory instance with `createSandbox` without binding a port.

## Getting Started

Use Node.js 24 or later, or Bun. Keep the server on `127.0.0.1`. Its control API does not require authentication.

```sh
npm install -D @senlys/sandbox@next
npx senly-sandbox
```

<details>
<summary>pnpm, Yarn, or Bun</summary>

- pnpm · `pnpm add -D @senlys/sandbox@next && pnpm exec senly-sandbox`
- Yarn · `yarn add -D @senlys/sandbox@next && yarn senly-sandbox`
- Bun · `bun add -D @senlys/sandbox@next && bun run senly-sandbox`

</details>

The server listens at `http://127.0.0.1:8989` and prints test credentials for Daraja. Use the [sandbox guide](https://senly.dev/docs/sandbox) to find the right address for each network.

<details>
<summary>In-memory tests</summary>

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

</details>

## Contributing

Open an [issue](https://github.com/selemondev/senly/issues) to report a bug or request a feature.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
