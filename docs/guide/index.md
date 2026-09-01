# Introduction

Senly is a TypeScript monorepo for billing systems that use mobile money.

The repository separates billing contracts from provider adapters and runtime services. Applications can use the unified entry point or select focused packages.

::: tip Source of truth
The source code and tests are authoritative. If this site conflicts with them, follow the repository and update the affected page in the same change.
:::

## How the packages fit together

The `senly` package provides one entry point for core billing contracts, schema tools, and webhooks.

Focused packages keep infrastructure concerns independent. They cover schemas, lifecycle state, webhooks, email, logging, Redis, runtime helpers, errors, and user-interface components.

This structure lets an application depend only on the parts that it uses.

## Core package groups

### Billing foundations

`@senly/schema` defines portable database schemas and generates definitions for PostgreSQL and MySQL.

`@senly/machines` defines payment, subscription, and invoice state transitions with XState.

`@senly/errors` provides error codes, typed helpers, and a provider error registry.

### Runtime integrations

`@senly/webhooks` signs and verifies webhook payloads. It also validates destinations and defines delivery headers.

`@senly/email` defines provider-neutral email contracts and adapters for supported email services.

`@senly/redis` defines a normalized Redis client contract and adapters for supported Redis clients.

### Application support

`@senly/logger` provides structured logging, enrichment, redaction, sampling, drains, and event streams.

`@senly/std-env` provides runtime-neutral environment, terminal, and logging helpers.

`@senly/ui` provides accessible React components for Senly applications.

## Next steps

- Read the [package catalog](/packages/) to select a package.
- Read the [development guide](/guide/development) to work on this repository.
