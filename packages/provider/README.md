# @senlys/provider

Register payment providers in [Senly Core](https://senly.dev/docs/manual-setup) from one package that includes Daraja, Paystack, Stripe, Bachs, Flutterwave, and stablecoin transfers by importing each provider from its own entry point.

If you need to integrate a different gateway, follow [Create a custom payment provider](https://senly.dev/docs/payments/custom-provider) to build your adapter. Review the [Provider API reference](https://senly.dev/docs/payments/provider-api) for the expected inputs and outputs of every adapter method.

## Install

| Package manager | Command                        |
| --------------- | ------------------------------ |
| npm             | `npm install @senlys/provider` |
| pnpm            | `pnpm add @senlys/provider`    |
| Yarn            | `yarn add @senlys/provider`    |
| Bun             | `bun add @senlys/provider`     |

## Accept payments

This example enables M-PESA through [Daraja](https://senly.dev/docs/payments/daraja) and card payments through [Paystack](https://senly.dev/docs/payments/paystack) using the database and Redis clients from the manual setup guide.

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
	providers: [daraja(), paystack({ channel: "card" })],
});
```

Add your provider credentials to the server environment before starting the process.

| Provider    | Required variables                                                                                                               |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Daraja      | `DARAJA_CONSUMER_KEY`, `DARAJA_CONSUMER_SECRET`, `DARAJA_BUSINESS_SHORT_CODE`, `DARAJA_PASS_KEY`, `DARAJA_CALLBACK_TOKEN_SECRET` |
| Paystack    | `PAYSTACK_SECRET_KEY`, `PAYSTACK_INTEGRATION_ID`                                                                                 |
| Stripe      | `STRIPE_ACCOUNT_ID`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_SUCCESS_URL`, `STRIPE_CANCEL_URL`                     |
| Bachs       | `BACHS_ACCOUNT_ID`, `BACHS_API_KEY`, `BACHS_WEBHOOK_SECRET`                                                                      |
| Flutterwave | `FLUTTERWAVE_ACCOUNT_ID`, `FLUTTERWAVE_SECRET_KEY`, `FLUTTERWAVE_WEBHOOK_SECRET`, `FLUTTERWAVE_REDIRECT_URL`                     |

Use a test key with a test database for this example, and replace the example origin with the public HTTPS address of your app. Copy each hosted checkout provider webhook URL from [provider status](https://senly.dev/docs/cli/providers), and keep the full path because test URLs contain a `/scopes/` segment.

When you want to test one of the examples below, replace the `providers` array passed to `createSenly` and select a single provider for every payment method in each currency.

### [Stripe](https://senly.dev/docs/payments/stripe)

Install the [Stripe SDK](https://senly.dev/docs/payments/stripe) (`stripe@^23.4.0`) on your billing server so customers can pay by card in USD, EUR, or GBP.

```ts
import { stripe } from "@senlys/provider/stripe";

export const providers = [stripe()];
```

### [Bachs](https://senly.dev/docs/payments/bachs)

When customers pay in NGN, they pick Bachs inside Senly and then select either card or bank transfer on the Bachs page.

```ts
import { bachs } from "@senlys/provider/bachs";

export const providers = [
	bachs({
		channel: ["card", "bank_transfer"],
		checkout: { experience: "provider" },
	}),
];
```

### [Flutterwave](https://senly.dev/docs/payments/flutterwave)

Use the numeric `account_id` from a verified Flutterwave transaction in the same mode, and pass the customer email address at checkout. When customers pay in KES, they can choose either card or M-PESA.

```ts
import { flutterwave } from "@senlys/provider/flutterwave";

export const providers = [flutterwave({ channel: ["card", "mpesa"] })];
```

## Choose the checkout

By default, customers pick a payment channel in Senly while Paystack collects card details on its own page. To let customers choose between card and mobile money directly on Paystack, apply this registration by itself.

```ts
import { paystack } from "@senlys/provider/paystack";

export const providers = [
	paystack({
		channel: ["card", "mobile_money"],
		checkout: { experience: "provider" },
	}),
];
```

Available channels depend on both the currency and your Paystack account. Keep managing your products, prices, and invoices inside Senly while Paystack receives the payment amount, currency, and transaction reference.

Read [Payment providers](https://senly.dev/docs/payments) when you need details on provider callbacks, Paybill reconciliation, or upgrade steps.
