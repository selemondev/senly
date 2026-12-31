# Changelog

## v0.4.0

[compare changes](https://github.com/selemondev/senly/compare/v0.3.0...v0.4.0)

### Features

- **billing:** Send SMS notices, route usage alerts and localize docs prices ([0fe45168c](https://github.com/selemondev/senly/commit/0fe45168c))

### ❤️ Contributors

- Selemon Brahanu ([@selemondev](https://github.com/selemondev))

## v0.3.0

[compare changes](https://github.com/selemondev/senly/compare/v0.2.1...v0.3.0)

### [Upgrade guide](https://github.com/selemondev/senly/blob/v0.3.0/packages/cli/upgrades/0.3.0.md)

### Features

- **core:** Register payment providers per instance and publish the 2026-12-27 API ([e7099dba4](https://github.com/selemondev/senly/commit/e7099dba4))
- **provider:** Add Stripe Checkout and card refunds ([cc1a96ba3](https://github.com/selemondev/senly/commit/cc1a96ba3))
- **provider:** Register payment providers by ID from an array ([5cde4b049](https://github.com/selemondev/senly/commit/5cde4b049))
- **provider:** Add Bachs hosted checkout and refund verification ([7c03821ee](https://github.com/selemondev/senly/commit/7c03821ee))
- **provider:** Add Flutterwave checkout and verify refund disbursements ([ad6178910](https://github.com/selemondev/senly/commit/ad6178910))
- **studio:** Separate queue activity from run filters and preview theme choices ([244382442](https://github.com/selemondev/senly/commit/244382442))
- **checkout:** Show hosted providers and their available payment methods ([d91fdc0fb](https://github.com/selemondev/senly/commit/d91fdc0fb))
- **docs:** Keep guides, search and Markdown exports on the selected API version ([a70927945](https://github.com/selemondev/senly/commit/a70927945))
- **cloudflare:** Host Studio and test callbacks on one hostname ([36e11eb8c](https://github.com/selemondev/senly/commit/36e11eb8c))
- **email:** Send billing emails through Sendy and track delivery in Studio ([89ea744ca](https://github.com/selemondev/senly/commit/89ea744ca))
- **docs:** Add a billing evaluation prompt to the homepage ([ac755928d](https://github.com/selemondev/senly/commit/ac755928d))

### Fixes

- **ci:** Resolve the comparison commit after a history rewrite ([ace4cd3d3](https://github.com/selemondev/senly/commit/ace4cd3d3))
- **ci:** Resolve documentation links against the generated reference pages ([21bfd9d5d](https://github.com/selemondev/senly/commit/21bfd9d5d))
- **ci:** Keep promotion title checks in the PR title workflow ([bdd2b2090](https://github.com/selemondev/senly/commit/bdd2b2090))
- **ci:** Resolve comparison commits and generate docs before checking links ([#2317](https://github.com/selemondev/senly/pull/2317))
- **lint:** Load the staged CLI manifest when checking imports ([7c2aa9bc7](https://github.com/selemondev/senly/commit/7c2aa9bc7))
- **lint:** Reject provider imports in Core and undeclared CLI dependencies ([f398e9b06](https://github.com/selemondev/senly/commit/f398e9b06))
- **checkout:** Settle payments confirmed after the deadline on open checkouts ([02104e264](https://github.com/selemondev/senly/commit/02104e264))
- **core:** Replace workers when the same Redis URL is configured again ([19b1df546](https://github.com/selemondev/senly/commit/19b1df546))
- **lint:** Drop the obsolete stk exception for provider records ([047e80977](https://github.com/selemondev/senly/commit/047e80977))
- **lint:** Check provider metadata in its new package and scan MCP readers ([59e01a937](https://github.com/selemondev/senly/commit/59e01a937))
- **checkout:** Accept the first payment after a currency switch ([a5f389d31](https://github.com/selemondev/senly/commit/a5f389d31))
- **lint:** Include the CLI manifest in the root TypeScript project ([81b96aaa4](https://github.com/selemondev/senly/commit/81b96aaa4))
- **hooks:** Read every changed path when selecting root type checks ([f180e364e](https://github.com/selemondev/senly/commit/f180e364e))
- **x402:** Use the owning instance for paid request handling ([e1caefa59](https://github.com/selemondev/senly/commit/e1caefa59))
- **release:** Check peer migrations against the upcoming release guide ([641e5e8c2](https://github.com/selemondev/senly/commit/641e5e8c2))
- **checkout:** Start the wallet fixture with its selected chain provider ([097f80e6f](https://github.com/selemondev/senly/commit/097f80e6f))
- **payments:** Trim trailing separators in one pass ([b4e6015cc](https://github.com/selemondev/senly/commit/b4e6015cc))
- **lint:** Reject runtime imports of optional payment drivers ([88f9ee5d5](https://github.com/selemondev/senly/commit/88f9ee5d5))
- **api:** Retain linked IDs in versioned discount responses ([5dbe7c78e](https://github.com/selemondev/senly/commit/5dbe7c78e))
- **studio:** Expose transfer reconciliation in the job templates ([bc67a58f0](https://github.com/selemondev/senly/commit/bc67a58f0))
- **payments:** Select phone prompts for the customer's test clock ([52ed3f255](https://github.com/selemondev/senly/commit/52ed3f255))
- **payments:** Enforce chain reversal approvals on unsolicited transfers ([4835d9b6f](https://github.com/selemondev/senly/commit/4835d9b6f))
- **core:** Name the versioned response type for declaration emit ([56fc1fad3](https://github.com/selemondev/senly/commit/56fc1fad3))
- **core:** Include every test registry in the TypeScript project ([ffc56049e](https://github.com/selemondev/senly/commit/ffc56049e))
- **provider:** Cancel unused requests and protect payment credentials ([27bdc2abd](https://github.com/selemondev/senly/commit/27bdc2abd))
- **cli:** Redact full provider settings in diagnostics ([c9e7fe4ef](https://github.com/selemondev/senly/commit/c9e7fe4ef))
- **deps:** Resolve node-forge to 1.6.0 ([ba525b783](https://github.com/selemondev/senly/commit/ba525b783))
- **payments:** Reconcile checkout callbacks after a lost payment response ([6e9632a4d](https://github.com/selemondev/senly/commit/6e9632a4d))
- **payments:** Enforce refund eligibility for the original payment method ([3d83231aa](https://github.com/selemondev/senly/commit/3d83231aa))
- **security:** Redact Bachs and Flutterwave credentials from diagnostics ([f6f6bf206](https://github.com/selemondev/senly/commit/f6f6bf206))
- **ingestion:** Reject LLM clients that cannot be metered ([13dc8a5fd](https://github.com/selemondev/senly/commit/13dc8a5fd))
- **ingestion:** Validate token totals and track background responses across workers ([d1639cbe7](https://github.com/selemondev/senly/commit/d1639cbe7))
- **ui:** Share focus rings and hover colors across form controls ([4b89e90b6](https://github.com/selemondev/senly/commit/4b89e90b6))
- **cli:** Pin receiving accounts to the selected provider registration ([5a9dee082](https://github.com/selemondev/senly/commit/5a9dee082))
- **studio:** Check the original payment channel before offering refunds ([84c67203b](https://github.com/selemondev/senly/commit/84c67203b))
- **docs:** Use published package names in CLI, Studio and Schema examples ([2c4bbd376](https://github.com/selemondev/senly/commit/2c4bbd376))
- **ci:** Check package contracts before push and stabilize payment tests ([b81f021f7](https://github.com/selemondev/senly/commit/b81f021f7))
- **docs:** Escape backslashes, brackets and backticks in llms.txt links ([16f2061bc](https://github.com/selemondev/senly/commit/16f2061bc))

### Refactors

- **provider:** Replace kind with type in provider results and callbacks ([1292642de](https://github.com/selemondev/senly/commit/1292642de))
- **provider:** Share Paystack request handling for checkout and refunds ([81d501c89](https://github.com/selemondev/senly/commit/81d501c89))
- **provider:** Group payment operations and share Daraja and chain definitions ([8e5eac28a](https://github.com/selemondev/senly/commit/8e5eac28a))
- **provider:** Define Daraja endpoints and model retries with a state machine ([b976e882f](https://github.com/selemondev/senly/commit/b976e882f))
- **provider:** Share environment validation and payment error handling ([d994b05e6](https://github.com/selemondev/senly/commit/d994b05e6))
- **provider:** Verify Paystack charges and refunds against the original checkout ([790b3d0fa](https://github.com/selemondev/senly/commit/790b3d0fa))
- **provider:** Verify Daraja prompts, transfers and reversals before settlement ([f01e31b36](https://github.com/selemondev/senly/commit/f01e31b36))
- **provider:** Group Daraja requests and callbacks by payment operation ([9fb8def75](https://github.com/selemondev/senly/commit/9fb8def75))

### Documentation

- **cli:** List Redis and MySQL peer ranges for upgrades to 0.2.1 ([c3b5218c0](https://github.com/selemondev/senly/commit/c3b5218c0))
- **payments:** Show how to register providers and migrate checkout integrations ([08b90674f](https://github.com/selemondev/senly/commit/08b90674f))
- **x402:** Remove the interactive request demo ([e8894222d](https://github.com/selemondev/senly/commit/e8894222d))
- **payments:** Explain each provider and show how to verify checkout ([6ae43b031](https://github.com/selemondev/senly/commit/6ae43b031))

### ❤️ Contributors

- Selemon Brahanu ([@selemondev](https://github.com/selemondev))
- [@deluxesande](https://github.com/deluxesande)

## v0.2.1

[compare changes](https://github.com/selemondev/senly/compare/v0.2.0...v0.2.1)

### [Upgrade guide](https://github.com/selemondev/senly/blob/v0.2.1/packages/cli/upgrades/0.2.1.md)

If the project uses `viem` 2.58.0 through 2.58.9, update it to 2.58.10 or a later 2.x version and refresh the lockfile. Projects without `viem` can skip this step.

| Package          | Optional peer | Before    | After      |
| ---------------- | ------------- | --------- | ---------- |
| `@senlys/core`   | `viem`        | `^2.58.0` | `^2.58.10` |
| `@senlys/react`  | `viem`        | `^2.58.0` | `^2.58.10` |
| `@senlys/svelte` | `viem`        | `^2.58.0` | `^2.58.10` |
| `@senlys/vue`    | `viem`        | `^2.58.0` | `^2.58.10` |

### Fixes

- **studio:** Attach metered usage_aggregation errors to meterId ([b82d8b6d4](https://github.com/selemondev/senly/commit/b82d8b6d4))
- **test:** Declare bun-types directly and reference bun-types/vitest ([d618427d9](https://github.com/selemondev/senly/commit/d618427d9))
- **studio:** Handle distinct handshake results in one millisecond ([8900118d4](https://github.com/selemondev/senly/commit/8900118d4))
- **core:** Round rate-limit retry delay after subtracting timestamps ([763b0dcc4](https://github.com/selemondev/senly/commit/763b0dcc4))
- **deps:** Patch dependencies flagged by the release audit ([1d652628c](https://github.com/selemondev/senly/commit/1d652628c))
- **cli:** Apply Nuxt and WalletConnect dependency fixes in senly init ([52d42fab2](https://github.com/selemondev/senly/commit/52d42fab2))
- **schema:** Pass the MySQL public key for fresh logins ([da994100e](https://github.com/selemondev/senly/commit/da994100e))
- **ci:** Detect dropped peer prereleases at the semver length limit ([7674eb001](https://github.com/selemondev/senly/commit/7674eb001))
- **cli:** Mine two confirmation blocks after the Anvil transfer receipt ([6f70d0ed0](https://github.com/selemondev/senly/commit/6f70d0ed0))

### Documentation

- **readme:** Add CI, npm version, and license badges ([d49742cbd](https://github.com/selemondev/senly/commit/d49742cbd))

### ❤️ Contributors

- Selemon Brahanu ([@selemondev](https://github.com/selemondev))

## v0.2.0

[compare changes](https://github.com/selemondev/senly/compare/v0.1.0...v0.2.0)

### Features

- **telemetry:** Deploy collector on dev and accept @senlys packages ([dd87a51e0](https://github.com/selemondev/senly/commit/dd87a51e0))

### Fixes

- **docs:** Mark 0.1.0 as released in the changelog ([b8e6b06d4](https://github.com/selemondev/senly/commit/b8e6b06d4))
- **docs:** Deploy from dev and point CLI reference links to senly.dev ([7e8312037](https://github.com/selemondev/senly/commit/7e8312037))
- Stop checkout email backtracking, reuse SQL plan scanning, and keep MCP HTTP errors safe ([ac682bd9d](https://github.com/selemondev/senly/commit/ac682bd9d))
- **core:** Scan masked payer phone numbers in one pass ([554848720](https://github.com/selemondev/senly/commit/554848720))
- **release:** Stop skipping the current manifest tag in release-version ([8d91a9edc](https://github.com/selemondev/senly/commit/8d91a9edc))

### ❤️ Contributors

- Selemon Brahanu ([@selemondev](https://github.com/selemondev))

## v0.1.0

Senly is an open-source TypeScript billing framework that runs inside an application or as a standalone service. Teams keep billing records in their own PostgreSQL or MySQL database and use their own payment credentials. Senly uses the MIT license and charges no fees.

[Quickstart](https://senly.dev/docs) · [Release notes](https://senly.dev/changelog#v0.1.0) · [Commit history](https://senly.dev/changelog#commits)

### Changes for preview users

- [Explicit API version requirement](https://senly.dev/docs/configuration). `createSenly` requires an explicit API version and blocks startup when the value is missing or unsupported. Set `version` to `2026-11-26` in `createSenly`. The API date is separate from the package release number.
- [Optional peer dependencies](https://senly.dev/docs/manual-setup). Database drivers, queue clients and storage SDKs are optional peer dependencies in Senly. Install `pg` for PostgreSQL or `mysql2` for MySQL when the application uses those databases. Install the Redis, queue and AWS storage clients that the application uses.
- [Server configuration](https://senly.dev/docs/secrets). Senly reads the signing secret from the environment and requires a trusted source for client IP addresses in production. Move `SenlyOptions.secret` to the `SENLY_SECRET` environment variable. Configure `trustedIpHeaders` or `trustSocketAddress` for production deployments.
- [Preview database migration](https://senly.dev/docs/cli/migrate). Preview databases require migrations for portal sessions, webhook secrets and invoice collection methods. Run **`senly migrate --dry-run`** to inspect the SQL before applying changes. Run **`senly migrate`** to apply the approved schema updates.
- [Per-currency balances and limits](https://senly.dev/docs/concepts/money). Senly stores every amount as integer minor units paired with an explicit currency. Invoice totals, balances and spending limits stay separate for each currency. Senly never converts currencies and records USDC and USDT as USD at par.
- [Required idempotency keys](https://senly.dev/docs/concepts/idempotency#operations-that-require-a-key). Checkout, subscription creation, seat assignments, invoice payments, refunds and payouts require an idempotency key. Send `Idempotency-Key` in HTTP requests or pass `idempotencyKey` in the SDK. Reuse the same key for retries. Missing required keys return HTTP 400.
- [Stored benefits portal sessions](https://senly.dev/docs/customer-portal#portal-sessions). Stored sessions replace previous benefits portal links. Issue replacement links with `POST /benefits/portal/sessions`. Previous and revoked portal links return HTTP 404.
- [Signed Better Auth webhooks](https://senly.dev/docs/plugins/built-in/better-auth). The Better Auth plugin requires signed webhooks for account updates and deletions. Set `webhookSecret` to sign each request with Standard Webhooks. Senly rejects signatures older than five minutes.
- [Signed Daraja callback tokens](https://senly.dev/docs/go-live). Signed Daraja callback tokens expire after 24 hours and replace the previous token format. When `DARAJA_CALLBACK_TOKEN_SECRET` is set, wait for pending M-PESA prompts to finish before upgrading. Senly rejects callbacks that use the previous token format.
- [Version 2 ingestion checkpoints](https://senly.dev/docs/ingestion#version-1-migration). Version 2 adds checksums to ingestion checkpoints and requires a fresh store. Stop intake, drain writers and reconcile old readings before seeding the new store. Custom stores must implement atomic `compareAndSwap`. Never copy version 1 checkpoints.
- [Inbound email adapter removal](https://senly.dev/docs/email). The email package removes the Inbound email adapter. Projects using Inbound must switch to Nodemailer over SMTP or another supported provider. Teams can also configure a custom email adapter.

### Billing and subscriptions

- [Product catalog](https://senly.dev/docs/catalog). Prices cover one-time, recurring and usage-based billing. Plans include tiered rates, per-seat pricing and trials. Customers combine eligible discounts up to a configured limit.
- [Checkout sessions](https://senly.dev/docs/checkout). Checkout handles one-time and subscription payments. The core package also provides guest checkout, promotion codes and reusable payment links. Each buyer gets a fresh session from a shared link.
- [Trials, seat changes and proration](https://senly.dev/docs/subscriptions). Subscriptions handle trials, seat updates and prorated plan changes. Applications can pause, resume, cancel or renew active subscriptions. Proration calculates plan credits from billed amounts.
- [Customer invoices](https://senly.dev/docs/invoices). The core package creates numbered PDF invoices with VAT and payment terms. Invoices handle partial payments. Customer credits, including overpayments, can reduce future invoices in the same currency.
- [VAT pricing and invoices](https://senly.dev/docs/tax). Products support VAT rates and tax-inclusive or tax-exclusive prices. Tax configuration includes the VAT basis and seller details. Credit notes adjust VAT.
- [Billing ledger](https://senly.dev/docs/concepts/money). A double-entry ledger records payments, receivables and refunds separately for each currency. Invoices for future service periods use deferred revenue. Revenue recognition follows each service period.
- [Metered usage billing](https://senly.dev/docs/metering). Senly tracks metered usage per billing cycle. Plans support prepaid credits and threshold invoices. Plans also support usage alerts and optional hard caps.
- [Product benefits](https://senly.dev/docs/benefits). Subscriptions grant entitlements to seat holders. Benefit options cover feature flags, usage limits, license keys, file downloads and credits. Integrations link GitHub repository access, Discord roles and Slack Connect to subscriptions.
- [Benefits portal access](https://senly.dev/docs/customer-portal). Customers claim license keys and download files through a signed benefits portal link. Customers link Discord or GitHub accounts in the portal. Signed links expire in 30 days by default and support early revocation.

### Payments and recovery

- [M-PESA and stablecoin payment networks](https://senly.dev/docs/payments). Teams connect their own provider credentials to accept M-PESA and stablecoin payments. M-PESA operates through Daraja in Kenya. Senly accepts USDC on EVM networks and Solana, and USDT on Tron.
- [Paid HTTP routes with x402](https://senly.dev/docs/x402). Senly protects HTTP routes with x402 v2 using USDC payments on Base. Protected endpoints charge customers per request. Merchants review route payments in Studio.
- [Agent commerce](https://senly.dev/docs/agents). Agents request quotes and place orders on behalf of a customer. Spending policies set separate limits for each currency. Configured policies can require human approval.
- [Refunds and payouts](https://senly.dev/docs/payments/refunds). The core package handles full and partial refunds. Core payments include M-PESA reversals and phone payouts. For stablecoins, the merchant sends funds and Senly checks the recorded transfer on the network.
- [Payment splits and payouts](https://senly.dev/docs/plugins/built-in/splits). Senly splits incoming payments between sellers and partners. Recipient records track each balance and adjust for refunds. Senly sends recipient payouts through mobile money.
- [Mobile money renewal reminders](https://senly.dev/docs/subscriptions/dunning). Senly emails a payment link for each mobile money renewal. The phone payment prompt starts only after the customer selects Pay. Reminders follow billing time zones and quiet hours.
- [M-PESA payment status recovery](https://senly.dev/docs/payments/methods). Senly checks provider status to capture confirmed M-PESA payments when a callback does not arrive. Confirmed M-PESA numbers are stored once without duplicates. The current default number stays unaffected if a confirmation for a previous number arrives late.
- [Invoice adjustments](https://senly.dev/docs/credit-notes). Credit notes reduce an open invoice, add customer credit or record a refund. Credit notes record VAT adjustments. The core package rejects any credit note that leaves an uncollectible remainder.
- [Payment link limits](https://senly.dev/docs/payment-links). Expired checkout sessions do not count against purchase limits on reusable payment links. When a slot is free, customers can start another checkout session. Completed purchases count against the purchase limit.

### Usage ingestion

- [Usage ingestion sources](https://senly.dev/docs/ingestion). Senly meters token usage, S3 uploads and OpenTelemetry spans as billing events. Timers and streams also emit meter events for billing. MQTT devices and hardware meters send counter, gauge and delta readings.
- [Ingestion recovery](https://senly.dev/docs/ingestion/mqtt). The Redis ingestion store leases each series to one writer at a time, and busy MQTT topics retry messages in order. Ingestion reports unprocessed messages. Delta readings with a stable ID keep their original timestamps.

### Billing screens and integrations

- [React, Vue and Svelte billing UI](https://senly.dev/docs/ui). Prebuilt billing screens for React, Vue and Svelte cover checkout, pricing tables and customer portals. Additional components display invoices and usage meters. Shared themes provide light and dark modes across every screen.
- [Invoice payments in the customer portal](https://senly.dev/docs/ui/customer-portal). After checkout in the customer portal, an invoice changes from Open to Paid and the Pay now button disappears. Customers choose a default M-PESA number for checkout. Holding Cancel plan starts a countdown with an Undo option.
- [Nuxt integration](https://senly.dev/docs/frameworks/nuxt). The Nuxt module adds billing routes, hosted checkout pages, customer portal pages and server access. CLI setup detects Nuxt projects and configures the module. Both the CLI and Studio recognize `defineSenlyConfig`.
- [UI library](https://senly.dev/docs/senly-ui). Accessible buttons, dialogs, tabs, selects and design tokens ship for React, Vue and Svelte. Applications use the component library independently. Select popups allow inline rendering.
- [Sliding active tab indicator](https://senly.dev/docs/senly-ui/components/tabs). `TabsList` in Vue and Svelte now displays a sliding active tab indicator that matches the React component. Changing the active tab slides the indicator to the new selection. Resizing the active tab adjusts the indicator width and height.
- [Plugin system](https://senly.dev/docs/plugins). Plugins add tables, endpoints, background jobs and billing hooks. Better Auth links users to customers and Cloudflare tunnel routes local payment callbacks. Telegram manages paid memberships and WhatsApp handles orders and invoice messages.
- [Transactional billing emails and testing](https://senly.dev/docs/email). The email package sends invoices, renewal reminders and usage alerts over SMTP or through provider SDK adapters. Supported delivery options include Nodemailer over SMTP, Resend, Postmark, SendGrid, Amazon SES and MailerSend. The email package includes local email testing.
- [Webhook signing, recovery and alerts](https://senly.dev/docs/webhooks). Senly signs deliveries in the Standard Webhooks format with HMAC by default and supports Ed25519 per endpoint. Failed deliveries retry with increasing delays. Webhook handling includes duplicate detection, secret rotation and failure alerts.

### Database and operations

- [Standalone schema compiler](https://senly.dev/docs/schema/quickstart). The schema compiler targets PostgreSQL and MySQL and works without the billing engine. The compiler generates SQL from typed schema definitions while TypeScript infers row types. The compiler compares a live database with the declared schema and plans migrations.
- [PostgreSQL guarded table name limits](https://senly.dev/docs/schema/tables/mutation-guards). The Senly Schema `guardedTableNameLimit` helper now matches PostgreSQL table name validation for `freezeWhen`. Tables with delete guards allow 42 characters, and tables with only update guards allow 44 characters. Delete guards reserve space in the table name limit for a truncate trigger.
- [Redis connections for rate limits and queues](https://senly.dev/docs/redis). The Redis package provides Redis connections that Senly uses for rate limits and queues. Applications connect through ioredis or Upstash. Rate-limited routes return HTTP 503 when the rate limit check cannot reach Redis.
- [Logging and errors](https://senly.dev/docs/logging-and-errors). The logger writes structured log events and connects to custom log drains. Field redaction and sampling filter recorded output. OpenTelemetry tracing and error codes diagnose requests.
- [Data controls](https://senly.dev/docs/data-retention). Core provides configurable retention for webhook payloads, delivery history and callback logs. Audit logs record who changed billing records. The CLI includes an opt-out for anonymous telemetry.

### Development tools

- [Guided CLI project setup](https://senly.dev/docs/cli/init). The guided CLI supports fourteen project starters and previews planned changes before writing files. The CLI checks payment providers and aligns the billing schema. Setup detects the framework, package manager, database driver and coding agents.
- [CLI operations](https://senly.dev/docs/cli). Teams review schema changes before applying migrations and generate SQL files with the CLI. Commands check provider status and diagnose configuration. The CLI also triggers test payments and forwards local webhooks.
- [CLI billing task shortcut](https://senly.dev/docs/cli/ai). The **`senly ai`** command passes a plain English billing request to an installed coding agent. The command displays progress and summarizes staged and untracked files. The CLI warns about partial edits after cancellation.
- [Studio workspace](https://senly.dev/docs/studio). Studio provides a local workspace to inspect customers, invoices, subscriptions, payments, usage meters and background jobs. Studio replays webhook deliveries and queries the database. Teams inspect test clocks and browse the API reference.
- [Schema visualizer in Studio](https://senly.dev/docs/studio/schema-visualizer). Studio inspects PostgreSQL and MySQL tables and relationships. Users filter tables by schema, source or search and refresh metadata after migrations. Table diagrams show column types, key badges and a Keys only toggle.
- [Test clocks](https://senly.dev/docs/test-clocks). Test clocks advance billing time on demand to run scheduled billing events. Advancing a clock triggers trial endings, renewal invoices and reminders. Test clocks simulate a specific payment failure only when the test configures that outcome.
- [Payment sandbox](https://senly.dev/docs/sandbox). Local simulations test payment flows without real funds. Supported networks include Daraja M-PESA, USDC on EVM chains and Solana, and USDT on Tron. Test scenarios reproduce delayed confirmations, missing callbacks, reversals and failures.
- [MCP server](https://senly.dev/docs/mcp). Coding tools connect to Senly over MCP to query documentation and billing data. Read-only clients search docs, inspect available operations and check billing records. Teams set permissions to control access to operational tools.
- [Billing guides and changelog](https://senly.dev/docs). The documentation includes a quickstart, nine industry examples and a changelog. The quickstart covers project setup and a simulated checkout, and product pages link directly to relevant guides. The changelog provides package filters, entry search, commit history and an RSS feed.

### Packages

`@senlys/cli`, `@senlys/core`, `@senlys/email`, `@senlys/ingestion`, `@senlys/logger`, `@senlys/mcp`, `@senlys/nuxt`, `@senlys/react`, `@senlys/redis`, `@senlys/sandbox`, `@senlys/schema`, `@senlys/studio`, `@senlys/svelte`, `@senlys/ui`, `@senlys/vue`, `@senlys/webhooks`.
