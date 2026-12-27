<p align="center">
  <a href="https://senly.dev">
    <img src="https://senly.dev/logo-mark.svg" alt="Senly" width="88" />
  </a>
</p>

<h1 align="center">Senly State Machines</h1>

<p align="center">
  Deterministic state transitions for billing infrastructure.
</p>

<p align="center">
  <a href="https://senly.dev/docs/invoices">Documentation</a> ·
  <a href="https://github.com/selemondev/senly/tree/dev/packages/machines">Source</a> ·
  <a href="https://senly.dev">Senly</a>
</p>

## Introduction

Senly State Machines provides the state transition rules that govern
the lifecycle of financial and billing resources across the Senly
ecosystem.

It separates lifecycle management from payment execution, persistence,
and application logic, establishing a consistent foundation for
determining how billing resources transition between states.

Rather than scattering status conditions throughout the billing engine,
Senly centralizes transition rules into reusable state machines.

## Features

- **Deterministic transitions** — Determine the next state from
  the current state and a given event.
- **Lifecycle management** — Represent the lifecycles of invoices,
  payments, subscriptions, and checkout sessions.
- **Transition validation** — Enforce the permitted state changes
  for each billing resource.
- **Shared state contracts** — Use consistent resource states
  and transition events across the ecosystem.
- **Separation of concerns** — Keep transition rules independent
  of database operations, payment providers, and application logic.
- **Testability** — Verify lifecycle behavior independently
  of external infrastructure.

## State Machines

| Domain                                                | Responsibility                                                 |
| ----------------------------------------------------- | -------------------------------------------------------------- |
| [Invoices](https://senly.dev/docs/invoices)           | Invoice finalization, payment, and lifecycle transitions.      |
| [Subscriptions](https://senly.dev/docs/subscriptions) | Subscription activation, pausing, resumption, and termination. |
| [Payments](https://senly.dev/docs/payments)           | Payment lifecycle and status transitions.                      |
| [Checkout](https://senly.dev/docs/checkout)           | Checkout session completion, expiration, and closure.          |

## Architecture

```mermaid
graph LR
    A[Current State] --> C[State Machine]
    B[Event] --> C

    C --> D{Valid Transition}
    D -->|Yes| E[Next State]
    D -->|No| F[Invalid Transition]
```

State machines define which transitions are permitted.
The billing engine remains responsible for coordinating persistence,
financial operations, and associated side effects.

This separation allows lifecycle rules to be evaluated and tested
without requiring a database connection or live payment provider.

## Getting Started

### Installation

Senly State Machines is an internal package within the Senly
workspace and is not published independently.

For workspace development, follow the
[project setup instructions](../../CONTRIBUTING.md#set-up-the-project).

### Basic Usage

Evaluate an invoice transition using its current state and
a lifecycle event.

`invoice.ts`

```ts
import { transitionInvoice } from "@senly/machines";
import { InvoiceStatus } from "@senly/shared";

const status = transitionInvoice(InvoiceStatus.DRAFT, {
	type: "FINALIZE",
});
```

The state machine evaluates the finalization event against
the invoice's current state and determines the resulting state.

## Design Principles

- **Explicit transitions** — Lifecycle changes are represented
  through defined events and states.
- **Consistency** — Billing resources follow shared transition
  rules regardless of where an operation originates.
- **Composability** — Transition logic can be incorporated into
  different billing workflows without duplicating lifecycle rules.
- **Isolation** — State transition logic remains separate from
  external infrastructure and financial side effects.

## Related Packages

| Package               | Description                                                        |
| --------------------- | ------------------------------------------------------------------ |
| [Core](../senly)      | Billing engine, financial operations, and lifecycle orchestration. |
| [Shared](../shared)   | Resource states, shared contracts, types, and utilities.           |
| [Errors](../errors)   | Structured error contracts.                                        |
| [Schema](../schema)   | Database definitions and persistence infrastructure.               |
| [Sandbox](../sandbox) | Local financial network simulation.                                |

## Documentation

- [Invoices](https://senly.dev/docs/invoices)
- [Subscriptions](https://senly.dev/docs/subscriptions)
- [Payments](https://senly.dev/docs/payments)
- [Checkout](https://senly.dev/docs/checkout)

## Contributing

Contributions are welcome. Follow the
[contributing guide](../../CONTRIBUTING.md) to get started.

[Report an Issue](https://github.com/selemondev/senly/issues) ·
[Discussions](https://github.com/selemondev/senly/discussions)

## License

[MIT](LICENSE) © 2026 Selemon Brahanu.
