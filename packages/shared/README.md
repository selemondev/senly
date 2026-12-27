<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly Shared</h1>

<p align="center">
  Shared domain contracts, monetary primitives, and utilities for billing infrastructure.
</p>

<p align="center">
  <a href="https://senly.dev/docs/concepts/money">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/shared">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly Shared provides the common types, domain contracts,
monetary primitives, and utilities used throughout the
Senly ecosystem.

It establishes a consistent representation of money,
financial resource states, customer entitlements, usage
allowances, and billing-related data across independently
developed packages.

By centralizing these definitions, Senly maintains a shared
domain language across its billing engine, state machines,
frontend components, and developer tooling.

## Features

- **Monetary primitives** — Represent financial amounts as
  integers in minor units alongside their currency codes.
- **Currency-aware arithmetic** — Perform monetary operations
  without combining incompatible currencies.
- **Currency isolation** — Aggregate balances and financial
  totals independently for each currency.
- **Monetary formatting** — Present monetary amounts using
  their corresponding currency representation.
- **Shared domain contracts** — Maintain consistent types
  and definitions across billing resources.
- **Resource states** — Provide common status definitions
  for financial and billing lifecycles.
- **Customer state** — Represent customer entitlements,
  benefits, grants, and usage limits.
- **Entitlement checks** — Evaluate feature access and
  usage allowances against customer state.
- **Browser-compatible customer state** — Provide customer
  state representations suitable for client-side consumption.

## Architecture

Senly Shared serves as a common domain foundation for
the surrounding ecosystem.

```mermaid
graph TD
    A[Senly Core] --> E[Senly Shared]
    B[State Machines] --> E
    C[Billing Core] --> E
    D[Developer Tooling] --> E

    E --> F[Monetary Primitives]
    E --> G[Domain Contracts]
    E --> H[Resource States]
    E --> I[Customer State]
    E --> J[Entitlement Utilities]
```

Each package retains responsibility for its own behavior
while relying on shared definitions and domain semantics.

## Getting Started

### Installation

Senly Shared is an internal package within the Senly workspace
and is not published independently.

For workspace development, follow the
[project setup instructions](../../CONTRIBUTING.md#set-up-the-project).

Public consumers can access supported shared utilities through
`@senlys/core`.

### Basic Usage

Create and combine monetary amounts denominated in the same
currency.

`total.ts`

```ts
import { addMoney, money } from "@senly/shared";

const total = addMoney(money(1500, "USD"), money(500, "USD"));
```

The resulting amount represents 2,000 USD minor units,
equivalent to USD 20.00.

### Public Usage

Applications using Senly Core can access shared monetary
utilities through the public package.

```sh
npm install @senlys/core
```

```ts
import { shared } from "@senlys/core";

const total = shared.addMoney(
	shared.money(1500, "USD"),
	shared.money(500, "USD"),
);

console.log(shared.formatMoney(total));
```

## Money and Currencies

Financial amounts are represented in integer minor units
and associated with three-letter ISO currency codes.

This representation provides a consistent foundation for
monetary operations without relying on floating-point
decimal arithmetic for financial amounts.

| Currency | Minor units | Monetary value |
| -------- | ----------: | -------------: |
| USD      |        1500 |      USD 15.00 |
| KES      |      150000 |   KES 1,500.00 |
| JPY      |        1500 |      JPY 1,500 |

The relationship between minor units and monetary values
depends on the currency.

### Currency Isolation

Amounts belonging to different currencies must remain
independent unless an explicit currency conversion occurs.

```ts
import { shared } from "@senlys/core";

const totals = shared.totalsByCurrency([
	shared.money(1500, "USD"),
	shared.money(500, "USD"),
	shared.money(150_000, "KES"),
	shared.money(5_000, "KES"),
]);

const usd = totals.get("USD");
const kes = totals.get("KES");

if (usd && kes) {
	console.log(shared.formatMoney(usd));
	console.log(shared.formatMoney(kes));
}
```

The resulting totals remain separated by currency:

- USD: 2,000 minor units.
- KES: 155,000 minor units.

Monetary aggregation does not perform foreign exchange
or assume equivalence between different currencies.

See [Money and Currencies](https://senly.dev/docs/concepts/money)
for monetary representation and arithmetic.

## Customer State

Senly Shared defines the contracts used to represent
a customer's relationship with billing resources,
entitlements, and consumption allowances.

These contracts provide a consistent representation of
customer state across server-side billing operations
and customer-facing interfaces.

| Contract                  | Responsibility                                   |
| ------------------------- | ------------------------------------------------ |
| `CustomerState`           | Customer billing and entitlement state.          |
| `CustomerStateBenefit`    | Benefits associated with customer access.        |
| `CustomerStateGrant`      | Granted entitlements and allowances.             |
| `CustomerStateLimit`      | Customer-specific limits.                        |
| `CustomerStateUsageLimit` | Usage allowances and consumption limits.         |
| `BrowserCustomerState`    | Customer state intended for browser consumption. |

## Entitlement Utilities

Shared entitlement utilities allow applications to evaluate
customer access and usage against their current customer state.

| Utility          | Responsibility                                          |
| ---------------- | ------------------------------------------------------- |
| `check`          | Evaluate customer entitlements.                         |
| `checkFlag`      | Evaluate feature flag access.                           |
| `checkUsage`     | Evaluate usage-based access.                            |
| `limit`          | Resolve customer limit information.                     |
| `toBrowserState` | Convert customer state into its browser representation. |

These utilities separate entitlement evaluation from
the surrounding application interface.

Client-side entitlement checks can inform interface behavior,
but privileged operations must still be authorized and
validated on the server.

## Design Principles

### Consistent Domain Semantics

Financial resources and customer state should have consistent
meanings regardless of which package consumes them.

### Explicit Currency Representation

Every monetary amount carries its currency. Arithmetic and
aggregation must respect currency boundaries.

### Shared Contracts

Independently developed packages rely on common definitions
rather than maintaining incompatible representations of
the same billing concepts.

### Separation of Concerns

Shared defines the domain primitives and contracts.
Billing execution, persistence, payment integrations,
and interface rendering remain responsibilities of
their respective packages.

## Related Packages

| Package                         | Description                                           |
| ------------------------------- | ----------------------------------------------------- |
| [Core](../senly)                | Programmable billing engine and financial operations. |
| [State Machines](../machines)   | Financial resource lifecycle and transition rules.    |
| [Billing Core](../billing-core) | Framework-independent billing interface behavior.     |
| [Errors](../errors)             | Structured error contracts and error codes.           |
| [Schema](../schema)             | Extensible database definitions and SQL compilation.  |
| [Ingestion](../ingestion)       | Usage collection and consumption measurement.         |

## Documentation

- [Money and Currencies](https://senly.dev/docs/concepts/money)
- [Customers](https://senly.dev/docs/concepts/customers)
- [Usage Metering](https://senly.dev/docs/metering)
- [API Reference](https://senly.dev/docs/api)

## Contributing

Contributions are welcome. Follow the
[contributing guide](../../CONTRIBUTING.md) to get started.

[Report an Issue](https://github.com/selemondev/senly/issues) ·
[Discussions](https://github.com/selemondev/senly/discussions)

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
