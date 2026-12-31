export const description =
	"Latest changes, improvements, and fixes across the Senly ecosystem.";

export type Update = {
	slug: string;
	date: string;
	category: string;
	title: string;
	summary: string;
	details: string[];
	href: string;
	guide: string;
	kind: "Feature" | "Fix" | "Breaking change";
	packages: [string, ...string[]];
};

type Version = `${number}.${number}.${number}`;
type Release = {
	version: Version | `${Version}-${string}`;
	unreleased: boolean;
	updates: Update[];
};

export const packageName = (name: string) => `@senlys/${name.toLowerCase()}`;

export const releases: Release[] = [
	{
		version: "0.4.0",
		unreleased: false,
		updates: [
			{
				slug: "billing-texts",
				date: "2026-12-31",
				category: "SMS",
				title: "Billing texts through Africa’s Talking, Termii and Twilio",
				summary:
					"Send payment receipts, trial reminders and failed payment notices by text.",
				details: [
					"Choose a provider for each country and preview the route for a phone number without sending a message.",
					"The SMS worker skips a queued receipt if the customer’s phone number has changed or is missing.",
				],
				href: "/docs/sms",
				guide: "SMS notifications",
				kind: "Feature",
				packages: ["SMS", "Core"],
			},
			{
				slug: "usage-alert-channels",
				date: "2026-12-31",
				category: "Usage",
				title: "Choose how customers receive usage alerts",
				summary:
					"Customers can receive a warning by email, SMS or both when they reach a usage threshold.",
				details: [
					"For a plan with 10,000 API calls per billing period, an 80% threshold gives the customer a warning with 2,000 calls left.",
					"The billing components show the channels configured for the account and preserve saved choices.",
				],
				href: "/docs/sms/messages#warn-a-customer-at-80",
				guide: "Messages and usage alerts",
				kind: "Feature",
				packages: ["Core", "SMS", "Email", "React", "Vue", "Svelte"],
			},
			{
				slug: "regional-prices",
				date: "2026-12-31",
				category: "Documentation",
				title: "Regional prices in billing examples",
				summary:
					"Guides, API examples and Markdown exports show sample prices in USD, KES, NGN, GBP, INR or EUR based on the reader’s country.",
				details: [
					"Each currency has its own catalog price. The monthly plan costs KES 1,500 in the Kenyan example and INR 1,200 in the Indian example.",
					"The sample amounts change together in code, invoices and checkout previews.",
				],
				href: "/docs/catalog",
				guide: "Products and prices",
				kind: "Feature",
				packages: ["Core"],
			},
		],
	},
	{
		version: "0.3.0",
		unreleased: false,
		updates: [
			{
				slug: "provider-registration",
				date: "2026-12-31",
				category: "Payments",
				title: "Register payment providers on each billing instance",
				summary:
					"Payment providers now live in @senlys/provider. Install the version that matches @senlys/core and register each provider the application accepts.",
				details: [
					"Before switching an existing Daraja integration, reconcile outstanding charges, retries, refunds and payouts.",
					"Applications can keep the 2026-11-26 API version while upgrading the packages.",
				],
				href: "/docs/payments#upgrade-an-existing-app",
				guide: "Upgrade an existing app",
				kind: "Breaking change",
				packages: ["Provider", "Core"],
			},
			{
				slug: "hosted-payment-providers",
				date: "2026-12-31",
				category: "Checkout",
				title: "Hosted checkout with Stripe, Bachs and Flutterwave",
				summary:
					"Checkout shows the payment methods available through each configured provider.",
				details: [
					"Senly checks the provider’s payment record before settling a checkout.",
					"Studio checks the original payment channel before offering a refund.",
				],
				href: "/docs/payments",
				guide: "Payment providers",
				kind: "Feature",
				packages: ["Provider", "Core", "Studio"],
			},
			{
				slug: "sendy-delivery",
				date: "2026-12-31",
				category: "Email",
				title: "Track Sendy invoice emails in Studio",
				summary:
					"The Sendy HTTP adapter links each invoice email to its delivery record in Studio.",
				details: [
					"Sendy assigns a job ID to each queued message. Use that ID to check delivery on the invoice.",
					"For messages sent over SMTP, check delivery in Sendy.",
				],
				href: "/docs/email/sendy",
				guide: "Set up Sendy",
				kind: "Feature",
				packages: ["Email", "Core", "Studio"],
			},
			{
				slug: "versioned-guides",
				date: "2026-12-31",
				category: "Documentation",
				title: "Guides and search for each API version",
				summary:
					"The version picker keeps guides, search results and Markdown exports on the selected API version.",
				details: [
					"The 2026-12-27 reference includes the new payment provider setup.",
					"Select 2026-11-26 to check the earlier request and response formats.",
				],
				href: "/docs/2026-12-27",
				guide: "Versioned documentation",
				kind: "Feature",
				packages: ["Core"],
			},
		],
	},
	{
		version: "0.2.1",
		unreleased: false,
		updates: [
			{
				slug: "viem-patch",
				date: "2026-12-27",
				category: "Dependencies",
				title: "New minimum version for viem",
				summary:
					"Core and the React, Vue and Svelte packages now require viem 2.58.10 or later in the 2.x series when installed.",
				details: [
					"For projects using viem 2.58.0 through 2.58.9, upgrade the dependency and refresh the lockfile.",
					"Projects without viem can skip this step.",
				],
				href: "https://github.com/selemondev/senly/blob/v0.2.1/packages/cli/upgrades/0.2.1.md",
				guide: "v0.2.1 upgrade guide",
				kind: "Fix",
				packages: ["Core", "React", "Vue", "Svelte"],
			},
		],
	},
	{
		version: "0.2.0",
		unreleased: false,
		updates: [
			{
				slug: "telemetry-collector",
				date: "2026-12-26",
				category: "Telemetry",
				title: "Telemetry for published Senly packages",
				summary:
					"The telemetry collector now accepts usage events from packages published under @senlys.",
				details: [
					"A CLI event can include the command name, flag names and duration. It omits flag values and database credentials.",
					"Preview an event locally or turn off telemetry before the first run.",
				],
				href: "/docs/telemetry",
				guide: "Telemetry settings",
				kind: "Feature",
				packages: ["CLI", "Core", "Studio"],
			},
		],
	},
	{
		version: "0.1.0",
		unreleased: false,
		updates: [
			{
				slug: "billing-framework",
				date: "2026-12-25",
				category: "Billing",
				title: "Build billing in TypeScript",
				summary:
					"Senly is an open-source TypeScript billing framework that runs inside an application or as a standalone service.",
				details: [
					"Teams keep billing records in their own PostgreSQL or MySQL database and use their own payment credentials.",
					"Senly uses the MIT license and charges no fees.",
				],
				href: "/docs/introduction",
				guide: "Introduction",
				kind: "Feature",
				packages: ["Core"],
			},
			{
				slug: "billing-guides",
				date: "2026-12-25",
				category: "Documentation",
				title: "Billing guides and changelog",
				summary:
					"The documentation includes a quickstart, nine industry examples and a changelog.",
				details: [
					"The quickstart covers project setup and a simulated checkout, and product pages link directly to relevant guides.",
					"The changelog provides package filters, entry search, commit history and an RSS feed.",
				],
				href: "/docs",
				guide: "Quickstart",
				kind: "Feature",
				packages: ["Core", "CLI"],
			},
			{
				slug: "billing-components",
				date: "2026-12-25",
				category: "Billing components",
				title: "React, Vue and Svelte billing UI",
				summary:
					"Prebuilt billing screens for React, Vue and Svelte cover checkout, pricing tables and customer portals.",
				details: [
					"Additional components display invoices and usage meters.",
					"Shared themes provide light and dark modes across every screen.",
				],
				href: "/docs/ui",
				guide: "Billing components",
				kind: "Feature",
				packages: ["React", "Vue", "Svelte"],
			},
			{
				slug: "ingestion-checkpoints",
				date: "2026-12-24",
				category: "Ingestion",
				title: "Version 2 ingestion checkpoints",
				summary:
					"Version 2 adds checksums to ingestion checkpoints and requires a fresh store.",
				details: [
					"Stop intake, drain writers and reconcile old readings before seeding the new store.",
					"Custom stores must implement atomic compareAndSwap. Never copy version 1 checkpoints.",
				],
				href: "/docs/ingestion#version-1-migration",
				guide: "Checkpoint migration",
				kind: "Breaking change",
				packages: ["Ingestion"],
			},
			{
				slug: "ingestion-recovery",
				date: "2026-12-24",
				category: "Ingestion",
				title: "Ingestion recovery",
				summary:
					"The Redis ingestion store leases each series to one writer at a time, and busy MQTT topics retry messages in order.",
				details: [
					"Ingestion reports unprocessed messages.",
					"Delta readings with a stable ID keep their original timestamps.",
				],
				href: "/docs/ingestion/mqtt",
				guide: "MQTT guide",
				kind: "Fix",
				packages: ["Ingestion"],
			},
			{
				slug: "component-library",
				date: "2026-12-24",
				category: "UI",
				title: "UI library",
				summary:
					"Accessible buttons, dialogs, tabs, selects and design tokens ship for React, Vue and Svelte.",
				details: [
					"Applications use the component library independently.",
					"Select popups allow inline rendering.",
				],
				href: "/docs/senly-ui",
				guide: "UI library",
				kind: "Feature",
				packages: ["UI"],
			},
			{
				slug: "billing-emails",
				date: "2026-12-23",
				category: "Email",
				title: "Transactional billing emails and testing",
				summary:
					"The email package sends invoices, renewal reminders and usage alerts over SMTP or through provider SDK adapters.",
				details: [
					"Supported delivery options include Nodemailer over SMTP, Resend, Postmark, SendGrid, Amazon SES and MailerSend.",
					"The email package includes local email testing.",
				],
				href: "/docs/email",
				guide: "Email providers",
				kind: "Feature",
				packages: ["Email", "Core"],
			},
			{
				slug: "portal-invoices",
				date: "2026-12-23",
				category: "Customer portal",
				title: "Invoice payments in the customer portal",
				summary:
					"After checkout in the customer portal, an invoice changes from Open to Paid and the Pay now button disappears.",
				details: [
					"Customers choose a default M-PESA number for checkout.",
					"Holding Cancel plan starts a countdown with an Undo option.",
				],
				href: "/docs/ui/customer-portal",
				guide: "Customer portal guide",
				kind: "Fix",
				packages: ["React", "Vue", "Svelte", "Nuxt"],
			},
			{
				slug: "mpesa-recovery",
				date: "2026-12-23",
				category: "Payments",
				title: "M-PESA payment status recovery",
				summary:
					"Senly checks provider status to capture confirmed M-PESA payments when a callback does not arrive.",
				details: [
					"Confirmed M-PESA numbers are stored once without duplicates.",
					"The current default number stays unaffected if a confirmation for a previous number arrives late.",
				],
				href: "/docs/payments/methods",
				guide: "Payment methods",
				kind: "Fix",
				packages: ["Core", "Nuxt"],
			},
			{
				slug: "cli-billing-tasks",
				date: "2026-12-23",
				category: "CLI",
				title: "CLI billing task shortcut",
				summary:
					"The senly ai command passes a plain English billing request to an installed coding agent.",
				details: [
					"The command displays progress and summarizes staged and untracked files.",
					"The CLI warns about partial edits after cancellation.",
				],
				href: "/docs/cli/ai",
				guide: "Billing tasks in the CLI",
				kind: "Feature",
				packages: ["CLI"],
			},
			{
				slug: "nuxt-module",
				date: "2026-12-21",
				category: "Nuxt",
				title: "Nuxt integration",
				summary:
					"The Nuxt module adds billing routes, hosted checkout pages, customer portal pages and server access.",
				details: [
					"CLI setup detects Nuxt projects and configures the module.",
					"Both the CLI and Studio recognize defineSenlyConfig.",
				],
				href: "/docs/frameworks/nuxt",
				guide: "Nuxt setup",
				kind: "Feature",
				packages: ["Nuxt", "CLI", "Studio"],
			},
			{
				slug: "studio-workspace",
				date: "2026-12-21",
				category: "Studio",
				title: "Studio workspace",
				summary:
					"Studio provides a local workspace to inspect customers, invoices, subscriptions, payments, usage meters and background jobs.",
				details: [
					"Studio replays webhook deliveries and queries the database.",
					"Teams inspect test clocks and browse the API reference.",
				],
				href: "/docs/studio",
				guide: "Studio guide",
				kind: "Feature",
				packages: ["Studio"],
			},
			{
				slug: "redis-connections",
				date: "2026-12-21",
				category: "Redis",
				title: "Redis connections for rate limits and queues",
				summary:
					"The Redis package provides Redis connections that Senly uses for rate limits and queues.",
				details: [
					"Applications connect through ioredis or Upstash.",
					"Rate-limited routes return HTTP 503 when the rate limit check cannot reach Redis.",
				],
				href: "/docs/redis",
				guide: "Redis setup",
				kind: "Feature",
				packages: ["Redis", "Core"],
			},
			{
				slug: "invoice-adjustments",
				date: "2026-12-20",
				category: "Invoices",
				title: "Invoice adjustments",
				summary:
					"Credit notes reduce an open invoice, add customer credit or record a refund.",
				details: [
					"Credit notes record VAT adjustments.",
					"The core package rejects any credit note that leaves an uncollectible remainder.",
				],
				href: "/docs/credit-notes",
				guide: "Credit notes",
				kind: "Fix",
				packages: ["Core"],
			},
			{
				slug: "retry-keys",
				date: "2026-12-20",
				category: "API",
				title: "Required idempotency keys",
				summary:
					"Checkout, subscription creation, seat assignments, invoice payments, refunds and payouts require an idempotency key.",
				details: [
					"Send Idempotency-Key in HTTP requests or pass idempotencyKey in the SDK.",
					"Reuse the same key for retries. Missing required keys return HTTP 400.",
				],
				href: "/docs/concepts/idempotency#operations-that-require-a-key",
				guide: "Idempotency guide",
				kind: "Breaking change",
				packages: ["Core"],
			},
			{
				slug: "payment-links",
				date: "2026-12-20",
				category: "Checkout",
				title: "Payment link limits",
				summary:
					"Expired checkout sessions do not count against purchase limits on reusable payment links.",
				details: [
					"When a slot is free, customers can start another checkout session.",
					"Completed purchases count against the purchase limit.",
				],
				href: "/docs/payment-links",
				guide: "Payment links",
				kind: "Fix",
				packages: ["Core"],
			},
			{
				slug: "schema-guard-limits",
				date: "2026-12-20",
				category: "Schema",
				title: "PostgreSQL guarded table name limits",
				summary:
					"The Senly Schema guardedTableNameLimit helper now matches PostgreSQL table name validation for freezeWhen.",
				details: [
					"Tables with delete guards allow 42 characters, and tables with only update guards allow 44 characters.",
					"Delete guards reserve space in the table name limit for a truncate trigger.",
				],
				href: "/docs/schema/tables/mutation-guards",
				guide: "Mutation guards",
				kind: "Fix",
				packages: ["Schema"],
			},
			{
				slug: "ui-tabs",
				date: "2026-12-20",
				category: "UI",
				title: "Sliding active tab indicator",
				summary:
					"TabsList in Vue and Svelte now displays a sliding active tab indicator that matches the React component.",
				details: [
					"Changing the active tab slides the indicator to the new selection.",
					"Resizing the active tab adjusts the indicator width and height.",
				],
				href: "/docs/senly-ui/components/tabs",
				guide: "Tabs reference",
				kind: "Feature",
				packages: ["UI"],
			},
			{
				slug: "cli-operations",
				date: "2026-12-18",
				category: "CLI",
				title: "CLI operations",
				summary:
					"Teams review schema changes before applying migrations and generate SQL files with the CLI.",
				details: [
					"Commands check provider status and diagnose configuration.",
					"The CLI also triggers test payments and forwards local webhooks.",
				],
				href: "/docs/cli",
				guide: "CLI reference",
				kind: "Feature",
				packages: ["CLI"],
			},
			{
				slug: "guided-setup",
				date: "2026-12-18",
				category: "CLI",
				title: "Guided CLI project setup",
				summary:
					"The guided CLI supports fourteen project starters and previews planned changes before writing files.",
				details: [
					"The CLI checks payment providers and aligns the billing schema.",
					"Setup detects the framework, package manager, database driver and coding agents.",
				],
				href: "/docs/cli/init",
				guide: "CLI setup guide",
				kind: "Feature",
				packages: ["CLI"],
			},
			{
				slug: "subscriptions",
				date: "2026-12-17",
				category: "Subscriptions",
				title: "Trials, seat changes and proration",
				summary:
					"Subscriptions handle trials, seat updates and prorated plan changes.",
				details: [
					"Applications can pause, resume, cancel or renew active subscriptions.",
					"Proration calculates plan credits from billed amounts.",
				],
				href: "/docs/subscriptions",
				guide: "Subscriptions",
				kind: "Feature",
				packages: ["Core"],
			},
			{
				slug: "renewal-reminders",
				date: "2026-12-17",
				category: "Subscriptions",
				title: "Mobile money renewal reminders",
				summary: "Senly emails a payment link for each mobile money renewal.",
				details: [
					"The phone payment prompt starts only after the customer selects Pay.",
					"Reminders follow billing time zones and quiet hours.",
				],
				href: "/docs/subscriptions/dunning",
				guide: "Payment reminders",
				kind: "Fix",
				packages: ["Core", "Email"],
			},
			{
				slug: "invoices",
				date: "2026-12-17",
				category: "Invoices",
				title: "Customer invoices",
				summary:
					"The core package creates numbered PDF invoices with VAT and payment terms.",
				details: [
					"Invoices handle partial payments.",
					"Customer credits, including overpayments, can reduce future invoices in the same currency.",
				],
				href: "/docs/invoices",
				guide: "Invoice guide",
				kind: "Feature",
				packages: ["Core"],
			},
			{
				slug: "checkout",
				date: "2026-12-17",
				category: "Checkout",
				title: "Checkout sessions",
				summary: "Checkout handles one-time and subscription payments.",
				details: [
					"The core package also provides guest checkout, promotion codes and reusable payment links.",
					"Each buyer gets a fresh session from a shared link.",
				],
				href: "/docs/checkout",
				guide: "Checkout sessions",
				kind: "Feature",
				packages: ["Core"],
			},
			{
				slug: "refunds-payouts",
				date: "2026-12-17",
				category: "Payments",
				title: "Refunds and payouts",
				summary: "The core package handles full and partial refunds.",
				details: [
					"Core payments include M-PESA reversals and phone payouts.",
					"For stablecoins, the merchant sends funds and Senly checks the recorded transfer on the network.",
				],
				href: "/docs/payments/refunds",
				guide: "Refunds",
				kind: "Feature",
				packages: ["Core"],
			},
			{
				slug: "usage-billing",
				date: "2026-12-17",
				category: "Usage",
				title: "Metered usage billing",
				summary: "Senly tracks metered usage per billing cycle.",
				details: [
					"Plans support prepaid credits and threshold invoices.",
					"Plans also support usage alerts and optional hard caps.",
				],
				href: "/docs/metering",
				guide: "Usage billing",
				kind: "Feature",
				packages: ["Core"],
			},
			{
				slug: "test-clocks",
				date: "2026-12-17",
				category: "Testing",
				title: "Test clocks",
				summary:
					"Test clocks advance billing time on demand to run scheduled billing events.",
				details: [
					"Advancing a clock triggers trial endings, renewal invoices and reminders.",
					"Test clocks simulate a specific payment failure only when the test configures that outcome.",
				],
				href: "/docs/test-clocks",
				guide: "Test clocks",
				kind: "Feature",
				packages: ["Core", "CLI", "Studio"],
			},
			{
				slug: "tax",
				date: "2026-12-17",
				category: "Invoices",
				title: "VAT pricing and invoices",
				summary:
					"Products support VAT rates and tax-inclusive or tax-exclusive prices.",
				details: [
					"Tax configuration includes the VAT basis and seller details.",
					"Credit notes adjust VAT.",
				],
				href: "/docs/tax",
				guide: "Tax guide",
				kind: "Feature",
				packages: ["Core"],
			},
			{
				slug: "database-upgrade",
				date: "2026-12-17",
				category: "Database",
				title: "Preview database migration",
				summary:
					"Preview databases require migrations for portal sessions, webhook secrets and invoice collection methods.",
				details: [
					"Run senly migrate --dry-run to inspect the SQL before applying changes.",
					"Run senly migrate to apply the approved schema updates.",
				],
				href: "/docs/cli/migrate",
				guide: "Migration guide",
				kind: "Breaking change",
				packages: ["Core", "CLI"],
			},
			{
				slug: "schema-visualizer",
				date: "2026-12-16",
				category: "Studio",
				title: "Schema visualizer in Studio",
				summary:
					"Studio inspects PostgreSQL and MySQL tables and relationships.",
				details: [
					"Users filter tables by schema, source or search and refresh metadata after migrations.",
					"Table diagrams show column types, key badges and a Keys only toggle.",
				],
				href: "/docs/studio/schema-visualizer",
				guide: "Schema visualizer guide",
				kind: "Feature",
				packages: ["Studio"],
			},
			{
				slug: "catalog-pricing",
				date: "2026-12-13",
				category: "Pricing",
				title: "Product catalog",
				summary: "Prices cover one-time, recurring and usage-based billing.",
				details: [
					"Plans include tiered rates, per-seat pricing and trials.",
					"Customers combine eligible discounts up to a configured limit.",
				],
				href: "/docs/catalog",
				guide: "Product catalog",
				kind: "Feature",
				packages: ["Core"],
			},
			{
				slug: "schema-compiler",
				date: "2026-12-13",
				category: "Schema",
				title: "Standalone schema compiler",
				summary:
					"The schema compiler targets PostgreSQL and MySQL and works without the billing engine.",
				details: [
					"The compiler generates SQL from typed schema definitions while TypeScript infers row types.",
					"The compiler compares a live database with the declared schema and plans migrations.",
				],
				href: "/docs/schema/quickstart",
				guide: "Schema quickstart",
				kind: "Feature",
				packages: ["Schema"],
			},
			{
				slug: "logging",
				date: "2026-12-13",
				category: "Logging",
				title: "Logging and errors",
				summary:
					"The logger writes structured log events and connects to custom log drains.",
				details: [
					"Field redaction and sampling filter recorded output.",
					"OpenTelemetry tracing and error codes diagnose requests.",
				],
				href: "/docs/logging-and-errors",
				guide: "Logging and errors",
				kind: "Feature",
				packages: ["Logger", "Core"],
			},
			{
				slug: "data-controls",
				date: "2026-12-13",
				category: "Privacy",
				title: "Data controls",
				summary:
					"Core provides configurable retention for webhook payloads, delivery history and callback logs.",
				details: [
					"Audit logs record who changed billing records.",
					"The CLI includes an opt-out for anonymous telemetry.",
				],
				href: "/docs/data-retention",
				guide: "Data retention",
				kind: "Feature",
				packages: ["Core", "CLI"],
			},
			{
				slug: "portal-access",
				date: "2026-12-13",
				category: "Customer portal",
				title: "Benefits portal access",
				summary:
					"Customers claim license keys and download files through a signed benefits portal link.",
				details: [
					"Customers link Discord or GitHub accounts in the portal.",
					"Signed links expire in 30 days by default and support early revocation.",
				],
				href: "/docs/customer-portal",
				guide: "Benefits portal",
				kind: "Feature",
				packages: ["Core"],
			},
			{
				slug: "api-version",
				date: "2026-12-13",
				category: "API",
				title: "Explicit API version requirement",
				summary:
					"createSenly requires an explicit API version and blocks startup when the value is missing or unsupported.",
				details: [
					"Set version to 2026-11-26 in createSenly.",
					"The API date is separate from the package release number.",
				],
				href: "/docs/configuration",
				guide: "Configuration reference",
				kind: "Breaking change",
				packages: ["Core"],
			},
			{
				slug: "email-adapters",
				date: "2026-12-12",
				category: "Email",
				title: "Inbound email adapter removal",
				summary: "The email package removes the Inbound email adapter.",
				details: [
					"Projects using Inbound must switch to Nodemailer over SMTP or another supported provider.",
					"Teams can also configure a custom email adapter.",
				],
				href: "/docs/email",
				guide: "Email configuration",
				kind: "Breaking change",
				packages: ["Email"],
			},
			{
				slug: "plugins",
				date: "2026-12-11",
				category: "Plugins",
				title: "Plugin system",
				summary:
					"Plugins add tables, endpoints, background jobs and billing hooks.",
				details: [
					"Better Auth links users to customers and Cloudflare tunnel routes local payment callbacks.",
					"Telegram manages paid memberships and WhatsApp handles orders and invoice messages.",
				],
				href: "/docs/plugins",
				guide: "Plugin guide",
				kind: "Feature",
				packages: ["Core"],
			},
			{
				slug: "webhook-deliveries",
				date: "2026-12-11",
				category: "Webhooks",
				title: "Webhook signing, recovery and alerts",
				summary:
					"Senly signs deliveries in the Standard Webhooks format with HMAC by default and supports Ed25519 per endpoint.",
				details: [
					"Failed deliveries retry with increasing delays.",
					"Webhook handling includes duplicate detection, secret rotation and failure alerts.",
				],
				href: "/docs/webhooks",
				guide: "Webhook guide",
				kind: "Feature",
				packages: ["Core", "Webhooks"],
			},
			{
				slug: "payment-splits",
				date: "2026-12-10",
				category: "Payments",
				title: "Payment splits and payouts",
				summary: "Senly splits incoming payments between sellers and partners.",
				details: [
					"Recipient records track each balance and adjust for refunds.",
					"Senly sends recipient payouts through mobile money.",
				],
				href: "/docs/plugins/built-in/splits",
				guide: "Payment splits",
				kind: "Feature",
				packages: ["Core"],
			},
			{
				slug: "sandbox",
				date: "2026-12-08",
				category: "Testing",
				title: "Payment sandbox",
				summary: "Local simulations test payment flows without real funds.",
				details: [
					"Supported networks include Daraja M-PESA, USDC on EVM chains and Solana, and USDT on Tron.",
					"Test scenarios reproduce delayed confirmations, missing callbacks, reversals and failures.",
				],
				href: "/docs/sandbox",
				guide: "Local sandbox",
				kind: "Feature",
				packages: ["Sandbox"],
			},
			{
				slug: "mcp-tools",
				date: "2026-12-08",
				category: "MCP",
				title: "MCP server",
				summary:
					"Coding tools connect to Senly over MCP to query documentation and billing data.",
				details: [
					"Read-only clients search docs, inspect available operations and check billing records.",
					"Teams set permissions to control access to operational tools.",
				],
				href: "/docs/mcp",
				guide: "MCP setup",
				kind: "Feature",
				packages: ["MCP", "CLI"],
			},
			{
				slug: "benefits-access",
				date: "2026-12-07",
				category: "Entitlements",
				title: "Product benefits",
				summary: "Subscriptions grant entitlements to seat holders.",
				details: [
					"Benefit options cover feature flags, usage limits, license keys, file downloads and credits.",
					"Integrations link GitHub repository access, Discord roles and Slack Connect to subscriptions.",
				],
				href: "/docs/benefits",
				guide: "Benefits",
				kind: "Feature",
				packages: ["Core"],
			},
			{
				slug: "ingestion-sources",
				date: "2026-12-04",
				category: "Ingestion",
				title: "Usage ingestion sources",
				summary:
					"Senly meters token usage, S3 uploads and OpenTelemetry spans as billing events.",
				details: [
					"Timers and streams also emit meter events for billing.",
					"MQTT devices and hardware meters send counter, gauge and delta readings.",
				],
				href: "/docs/ingestion",
				guide: "Usage ingestion",
				kind: "Feature",
				packages: ["Ingestion"],
			},
			{
				slug: "agent-orders",
				date: "2026-12-04",
				category: "Commerce",
				title: "Agent commerce",
				summary:
					"Agents request quotes and place orders on behalf of a customer.",
				details: [
					"Spending policies set separate limits for each currency.",
					"Configured policies can require human approval.",
				],
				href: "/docs/agents",
				guide: "Agent orders",
				kind: "Feature",
				packages: ["Core"],
			},
			{
				slug: "paid-routes",
				date: "2026-11-28",
				category: "Payments",
				title: "Paid HTTP routes with x402",
				summary:
					"Senly protects HTTP routes with x402 v2 using USDC payments on Base.",
				details: [
					"Protected endpoints charge customers per request.",
					"Merchants review route payments in Studio.",
				],
				href: "/docs/x402",
				guide: "x402 payments",
				kind: "Feature",
				packages: ["Core"],
			},
			{
				slug: "payment-networks",
				date: "2026-11-28",
				category: "Payments",
				title: "M-PESA and stablecoin payment networks",
				summary:
					"Teams connect their own provider credentials to accept M-PESA and stablecoin payments.",
				details: [
					"M-PESA operates through Daraja in Kenya.",
					"Senly accepts USDC on EVM networks and Solana, and USDT on Tron.",
				],
				href: "/docs/payments",
				guide: "Payment providers",
				kind: "Feature",
				packages: ["Core"],
			},
			{
				slug: "portal-sessions",
				date: "2026-11-28",
				category: "Customer portal",
				title: "Stored benefits portal sessions",
				summary: "Stored sessions replace previous benefits portal links.",
				details: [
					"Issue replacement links with POST /benefits/portal/sessions.",
					"Previous and revoked portal links return HTTP 404.",
				],
				href: "/docs/customer-portal#portal-sessions",
				guide: "Portal sessions",
				kind: "Breaking change",
				packages: ["Core"],
			},
			{
				slug: "currency-balances",
				date: "2026-11-27",
				category: "Billing",
				title: "Per-currency balances and limits",
				summary:
					"Senly stores every amount as integer minor units paired with an explicit currency.",
				details: [
					"Invoice totals, balances and spending limits stay separate for each currency.",
					"Senly never converts currencies and records USDC and USDT as USD at par.",
				],
				href: "/docs/concepts/money",
				guide: "Money and currencies",
				kind: "Breaking change",
				packages: ["Core"],
			},
			{
				slug: "production-setup",
				date: "2026-11-27",
				category: "Configuration",
				title: "Server configuration",
				summary:
					"Senly reads the signing secret from the environment and requires a trusted source for client IP addresses in production.",
				details: [
					"Move SenlyOptions.secret to the SENLY_SECRET environment variable.",
					"Configure trustedIpHeaders or trustSocketAddress for production deployments.",
				],
				href: "/docs/secrets",
				guide: "Secrets and credentials",
				kind: "Breaking change",
				packages: ["Core", "CLI"],
			},
			{
				slug: "optional-drivers",
				date: "2026-11-26",
				category: "Configuration",
				title: "Optional peer dependencies",
				summary:
					"Database drivers, queue clients and storage SDKs are optional peer dependencies in Senly.",
				details: [
					"Install pg for PostgreSQL or mysql2 for MySQL when the application uses those databases.",
					"Install the Redis, queue and AWS storage clients that the application uses.",
				],
				href: "/docs/manual-setup",
				guide: "Manual setup",
				kind: "Breaking change",
				packages: ["Core"],
			},
			{
				slug: "signed-subjects",
				date: "2026-11-26",
				category: "Plugins",
				title: "Signed Better Auth webhooks",
				summary:
					"The Better Auth plugin requires signed webhooks for account updates and deletions.",
				details: [
					"Set webhookSecret to sign each request with Standard Webhooks.",
					"Senly rejects signatures older than five minutes.",
				],
				href: "/docs/plugins/built-in/better-auth",
				guide: "Better Auth guide",
				kind: "Breaking change",
				packages: ["Core"],
			},
			{
				slug: "daraja-callbacks",
				date: "2026-11-26",
				category: "Payments",
				title: "Signed Daraja callback tokens",
				summary:
					"Signed Daraja callback tokens expire after 24 hours and replace the previous token format.",
				details: [
					"When DARAJA_CALLBACK_TOKEN_SECRET is set, wait for pending M-PESA prompts to finish before upgrading.",
					"Senly rejects callbacks that use the previous token format.",
				],
				href: "/docs/go-live",
				guide: "Production checklist",
				kind: "Breaking change",
				packages: ["Core"],
			},
			{
				slug: "ledger",
				date: "2026-11-25",
				category: "Billing",
				title: "Billing ledger",
				summary:
					"A double-entry ledger records payments, receivables and refunds separately for each currency.",
				details: [
					"Invoices for future service periods use deferred revenue.",
					"Revenue recognition follows each service period.",
				],
				href: "/docs/concepts/money",
				guide: "Money and currencies",
				kind: "Feature",
				packages: ["Core"],
			},
		],
	},
];
