<p align="center">
  <a href="https://beta.senly.dev"><img src="https://beta.senly.dev/logo-mark.svg" alt="Senly" width="88" /></a>
</p>

<h1 align="center">Senly Shared</h1>

<p align="center">
  Private workspace package with shared minor-unit money helpers and types for Senly packages.
</p>

<p align="center">
  <a href="https://beta.senly.dev/docs/concepts/money"><strong>Documentation</strong></a>
  ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/shared">Source</a>
  ·
  <a href="https://github.com/selemondev/senly/issues/new">Report a bug</a>
</p>

This private workspace package is bundled into public Senly packages and is not published to npm. External applications import `shared` from Core.

## Group totals by currency

Pass minor-unit amounts from multiple currencies to compute separate per-currency totals.

```ts
import { money, totalsByCurrency } from "@senly/shared";

const totals = totalsByCurrency([
	money(150000, "KES"),
	money(2500, "USD"),
	money(5000, "KES"),
]);

console.log(totals.get("KES"), totals.get("USD"));
```

Each currency receives its own integer total with no exchange rates or cross-currency sums. Keep every calculation scoped to one currency.

## Source files

- [`money.ts`](./src/money.ts)
- [`money-format.ts`](./src/money-format.ts)
- [`customer-state.ts`](./src/customer-state.ts)
- [`currency.ts`](./src/currency.ts)

## Documentation

- [Money and currencies](https://beta.senly.dev/docs/concepts/money)
- [Customer records](https://beta.senly.dev/docs/concepts/customers)

## License

This package is open-source software under the [MIT license](https://github.com/selemondev/senly/blob/dev/packages/shared/LICENSE). © 2026 Senly.
