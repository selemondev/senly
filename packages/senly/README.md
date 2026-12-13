<p align="center">
  <a href="https://beta.senly.dev"><img src="https://beta.senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Core</h1>

<p align="center">
  Senly Core embeds a TypeScript billing server that handles checkout, subscriptions, usage and invoices inside an application.
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs/manual-setup"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/senly"><strong>Source</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new"><strong>Report a bug</strong></a>
</p>

`@senlys/core` · Node.js 24+

## Quick start

| Package manager | Install                         |
| --------------- | ------------------------------- |
| `npm`           | `npm install @senlys/core@next` |
| `pnpm`          | `pnpm add @senlys/core@next`    |
| `Yarn`          | `yarn add @senlys/core@next`    |
| `Bun`           | `bun add @senlys/core@next`     |

## Serve billing requests

Every `createSenly` call requires an explicit API version. Senly rejects missing or unsupported versions at startup.

```ts
import { createSenly, type SenlyOptions } from "@senlys/core";

export function billingHandler(options: Omit<SenlyOptions, "version">) {
	const billing = createSenly({ ...options, version: "2026-11-26" });
	return billing.handler;
}
```

## Sum invoice amounts

Add two KES invoice amounts with `shared` from `@senlys/core`.

```ts
import { shared } from "@senlys/core";

const subtotal = shared.money(150000, "KES");
const fee = shared.money(5000, "KES");
const total = shared.addMoney(subtotal, fee);

console.log(shared.formatMoney(total));
```

The call returns `155000` KES minor units. When inputs share one currency, `shared.addMoney` sums their integer values.

Store every amount as an integer in minor units with its currency code. For multiple currencies, call `shared.totalsByCurrency`.

## Package entry points

| Import                 | Use                                              |
| ---------------------- | ------------------------------------------------ |
| `@senlys/core`         | Billing instance, HTTP handler and money helpers |
| `@senlys/core/plugins` | Built-in plugins                                 |
| `@senlys/core/schemas` | Request and response schemas                     |
| `@senlys/core/errors`  | Typed API errors                                 |
| `@senlys/core/storage` | Storage adapters                                 |

## Documentation

- [Manual setup](https://beta.senly.dev/docs/manual-setup)
- [Billing configuration](https://beta.senly.dev/docs/configuration)
- [Money and currencies](https://beta.senly.dev/docs/concepts/money)
- [Checkout](https://beta.senly.dev/docs/checkout)
- [Subscriptions](https://beta.senly.dev/docs/subscriptions)
- [Usage metering](https://beta.senly.dev/docs/metering)

## License

[MIT](https://github.com/selemondev/senly/blob/dev/packages/senly/LICENSE)
