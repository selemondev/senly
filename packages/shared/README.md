<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Shared</h1>

<p align="center">
  Keep each amount with its currency.
</p>

<p align="center">
  <a href="https://senly.dev/docs/concepts/money">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/shared">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Shared gives Senly packages common types for money, customer benefits, and usage limits.

## Features

- **[Amounts](https://senly.dev/docs/concepts/money)** · Record amounts in the smallest unit of each currency, such as cents for USD.
- **[Per-currency totals](https://senly.dev/docs/concepts/money)** · Group money values into separate totals for each currency without converting amounts.
- **[Customer records](https://senly.dev/docs/concepts/customers)** · Describe a customer’s benefits and remaining usage limits.

## Getting Started

This package is private to the Senly workspace. In an application, import `shared` from Senly Core.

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

See [money and currencies](https://senly.dev/docs/concepts/money) for more examples.

## Contributing

Open an [issue](https://github.com/selemondev/senly/issues) to report a bug or request a feature.

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
