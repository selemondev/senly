<p align="center">
  <a href="https://senly.dev"><img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Shared</h1>

<p align="center">
  Use minor-unit money helpers and shared billing types across Senly packages.
</p>

<p align="center">
  <a href="https://senly.dev/docs/concepts/money"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/shared">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

The Shared package is private to the Senly workspace and has no standalone install. External applications import `shared` from Core.

## Group totals by currency

Pass minor-unit amounts created with `money` to `totalsByCurrency` to compute separate per-currency totals.

`currency-totals.ts`

```ts
import { money, totalsByCurrency } from "@senly/shared";

const totals = totalsByCurrency([
	money(150000, "KES"),
	money(2500, "USD"),
	money(5000, "KES"),
]);

console.log(totals.get("KES"), totals.get("USD"));
```

The example prints separate totals of `155000` minor units for `KES` and `2500` minor units for `USD`. Pair every minor-unit amount with its currency, and never sum or convert across currencies.

## Source files

- [`money.ts`](./src/money.ts)
- [`money-format.ts`](./src/money-format.ts)
- [`customer-state.ts`](./src/customer-state.ts)
- [`currency.ts`](./src/currency.ts)

## Documentation

- [Money and currencies](https://senly.dev/docs/concepts/money)
- [Customer records](https://senly.dev/docs/concepts/customers)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/shared/LICENSE). © 2026 Senly.
