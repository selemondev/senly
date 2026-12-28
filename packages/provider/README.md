# @senlys/provider

Register payment providers in [Senly Core](https://senly.dev/docs/manual-setup).
One package includes Daraja, Paystack and stablecoin transfers. Import each
provider from its own entry point.

## Install

| Package manager | Command                        |
| --------------- | ------------------------------ |
| npm             | `npm install @senlys/provider` |
| pnpm            | `pnpm add @senlys/provider`    |
| Yarn            | `yarn add @senlys/provider`    |
| Bun             | `bun add @senlys/provider`     |

## Accept payments

This example adds M-PESA through Daraja and card payments through Paystack.
It uses the database and Redis clients from the manual setup guide.

```ts
import { createSenly } from "@senlys/core";
import { daraja } from "@senlys/provider/daraja";
import { paystack } from "@senlys/provider/paystack";
import { ioRedisAdapter } from "@senlys/redis/ioredis-adapter";

import { pool, redis } from "./db";

export const billing = createSenly({
	version: "2026-12-27",
	baseURL: "https://shop.example.com",
	database: pool,
	redis: ioRedisAdapter({ client: redis }),
	mode: "test",
	providers: {
		daraja: daraja(),
		paystack: paystack({ channel: "card" }),
	},
});
```

Set credentials in the server environment before startup.

| Provider | Required variables                                                                                                               |
| -------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Daraja   | `DARAJA_CONSUMER_KEY`, `DARAJA_CONSUMER_SECRET`, `DARAJA_BUSINESS_SHORT_CODE`, `DARAJA_PASS_KEY`, `DARAJA_CALLBACK_TOKEN_SECRET` |
| Paystack | `PAYSTACK_SECRET_KEY`, `PAYSTACK_INTEGRATION_ID`                                                                                 |

Use a test key and a test database for this example. Replace the example
origin with the public HTTPS address of the app. Copy the Paystack webhook URL from [provider status](https://senly.dev/docs/cli/providers).
The test URL includes a `/scopes/` segment. Keep the full path.

## Choose the checkout

By default, customers choose a channel in Senly. Paystack collects card
details on its own page. To let customers choose between card and mobile
money on Paystack, use this registration on its own.

```ts
import { paystack } from "@senlys/provider/paystack";

export const providers = {
	paystack: paystack({
		channel: ["card", "mobile_money"],
		checkout: { experience: "provider" },
	}),
};
```

The available channels depend on the currency and the Paystack account.
Keep products, prices and invoices in Senly. Paystack receives the payment
amount, currency and transaction reference.

See [Payment providers](https://senly.dev/docs/payments) for callbacks,
Paybill reconciliation and upgrades.
