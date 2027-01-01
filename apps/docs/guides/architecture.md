# How Senly fits into an application

A TypeScript server can call Senly directly. Applications in other languages can use the HTTP API by mounting the Senly handler on a separate TypeScript server, for example under `/api/billing`. The team that runs the server owns its uptime, migrations, secrets and billing data.

Check the [package requirements](https://senly.dev/capabilities.md) before using the [architecture reference](https://senly.dev/docs/{{api}}/concepts/architecture.md) for API `{{api}}`.

## Choose a boundary

- For an existing signed webhook receiver, use `@senlys/webhooks` for compatible Standard Webhooks messages. Keep the raw body, local authorization, receipt storage and fulfillment code. A gateway with a different signature scheme still needs its own verifier.
- For SQL generation, `@senlys/schema` can describe tables without running a billing server. Keep the current migration runner.
- For usage collection, `@senlys/ingestion` needs a destination for meter events. A collector alone never issues an invoice.
- For an existing frontend, use `@senlys/ui` alone for controls. The React, Vue and Svelte billing components use that library and expect compatible billing data or endpoints. The Nuxt module combines server setup with Vue pages. Keep custom screens where the application already owns that flow.
- For a full billing lifecycle, use `@senlys/core`. It composes schema, Redis, email, logging and webhook facilities. Current source separates [provider adapters](https://senly.dev/docs/{{api}}/payments.md) from core. The CLI, Studio, sandbox and MCP server are optional tools.

## Follow a payment

A server route authorizes a customer or tenant before it asks Senly to create a checkout. The provider processes the payment. Settlement can arrive later through a callback or a status check. A browser redirect alone cannot prove payment. Fulfill once after verified settlement and reconcile ambiguous results against provider records.

[SQL](https://senly.dev/docs/{{api}}/manual-setup.md) holds the billing records, balances and idempotency keys. [Redis](https://senly.dev/docs/{{api}}/redis.md) holds queue work and shared rate limits. Keep workers available for renewals, payment checks and webhook retries. Monitor delayed and failed jobs, use a readiness probe and drain work with `billing.close()` on shutdown. A request-only runtime needs a plan for background execution.

The application owns identity, permission checks, access enforcement and links to its accounting system. Store integer minor units with a currency. Keep each currency separate. Senly treats USDC and USDT as USD at 1:1 and performs no exchange. Use the full record set for each balance or reconciliation.

## Extend the server

Use [plugins](https://senly.dev/docs/{{api}}/plugins.md) for application-specific tables, endpoints, hooks and jobs. To notify another service, send [webhooks](https://senly.dev/docs/{{api}}/webhooks.md) and deduplicate deliveries in the receiving service. A provider adapter connects a payment method. Plan the transfer of customer accounts and mandates with the provider.
