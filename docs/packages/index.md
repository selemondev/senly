# Packages

Senly uses focused packages for billing contracts, infrastructure adapters, and application support.

The `senly` package combines the core public contracts. Use a focused package when an application needs a smaller dependency boundary.

## Catalog

| Package | Purpose |
| --- | --- |
| [`senly`](https://github.com/selemondev/senly/tree/dev/packages/senly) | Unified entry point for core billing contracts, schema tools, and webhooks. |
| [`@senly/schema`](https://github.com/selemondev/senly/tree/dev/packages/schema) | Portable database schemas and generated definitions for PostgreSQL and MySQL. |
| [`@senly/machines`](https://github.com/selemondev/senly/tree/dev/packages/machines) | XState lifecycle machines for payments, subscriptions, and invoices. |
| [`@senly/webhooks`](https://github.com/selemondev/senly/tree/dev/packages/webhooks) | Webhook signing, verification, delivery headers, and destination validation. |
| [`@senly/email`](https://github.com/selemondev/senly/tree/dev/packages/email) | Provider-neutral email contracts and service adapters. |
| [`@senly/logger`](https://github.com/selemondev/senly/tree/dev/packages/logger) | Structured logging, enrichment, redaction, sampling, drains, and event streams. |
| [`@senly/redis`](https://github.com/selemondev/senly/tree/dev/packages/redis) | Normalized Redis contracts and adapters for ioredis and Upstash. |
| [`@senly/errors`](https://github.com/selemondev/senly/tree/dev/packages/errors) | Error codes, typed error helpers, and the provider error registry. |
| [`@senly/std-env`](https://github.com/selemondev/senly/tree/dev/packages/std-env) | Runtime-neutral environment, terminal, and logging helpers. |
| [`@senly/shared`](https://github.com/selemondev/senly/tree/dev/packages/shared) | Shared types, constants, and utilities for Senly packages. |
| [`@senly/ui`](https://github.com/selemondev/senly/tree/dev/packages/ui) | Accessible React components for Senly applications. |

## Select a package

Use `senly` when the application needs the combined core API.

Use a focused package when the application needs one integration or contract. This choice keeps the application dependency graph small.

Review each package manifest before installation. The manifest lists its public entry points, peer dependencies, and runtime requirements.
