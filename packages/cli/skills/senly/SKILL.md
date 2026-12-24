---
name: senly
description: Use when adding or changing billing in a project that uses Senly (@senly/core), such as checkouts, subscriptions, usage meters, seats, invoices, refunds or the billing config in billing.ts.
---

# Senly billing

Senly runs billing inside this app. One instance, usually exported as `billing` from `src/billing.ts`, owns the
database tables, the payment provider calls, webhooks and emails. The HTTP handler is mounted under `/api/billing`.

## Rules

- Call the flat SDK from server code: `billing.<resource>.<action>(params)`. Never call it from the browser.
- Never read from or write to Senly tables with SQL, an ORM or a migration you wrote by hand. The SDK keeps the
  ledger, events, invoices and webhooks consistent; a direct write breaks them.
- https://beta.senly.dev/docs/concepts/events lists the events recorded when billing resources change. A status changes
  only through the SDK action, a provider result or a scheduled job that performs the move.
- Amounts are integers in the currency's minor unit (cents). `2500` is 25.00.
- Pass an `idempotency_key` for anything that can be retried, such as meter events from a request handler.
- After changing `billing.ts` (plugins, options, the schema it generates), run `npx @senly/cli migrate`.
- Check the setup with `npx @senly/cli doctor` before you report the work as done.

## Resources

`customers`, `checkout.sessions`, `products`, `prices`, `subscriptions`, `subscriptionItems` (and `.seats`),
`invoices`, `invoiceItems`, `paymentIntents`, `paymentMethods`, `refunds`, `discounts`, `benefits`, `licenseKeys`,
`meters`, `meterEvents`, `usageRecords`, `webhooks`, `events`, `agents` (identities, policies, quotes, orders).

Let TypeScript tell you the exact parameters; they use snake_case, like `customer_id` and `line_items`.

## Examples

```ts
import { billing } from "./billing";

// Start a subscription checkout and redirect the buyer to the URL.
const checkout = await billing.checkout.sessions.create(
	{
		mode: "SUBSCRIPTION",
		customer_id: customerId,
		line_items: [{ price_id: priceId, quantity: 1 }],
		success_url: "/welcome",
		cancel_url: "/pricing",
	},
	{ idempotencyKey: `checkout-${customerId}-${priceId}-${attemptId}` },
);

// Read a customer's subscriptions to gate features.
const { data } = await billing.subscriptions.list({ customer_id: customerId });

// Record usage for a metered price.
await billing.meterEvents.create({
	external_customer_id: userId,
	event_name: "api.call",
	idempotency_key: requestId,
});
```

## Commands

Commands that load the billing file accept `--runtime node|bun`. Every command accepts `--json`, which prints one JSON
document, and `--help --json`, which prints its arguments, options and result.

<!-- commands:start -->

- `npx @senly/cli init [dir]`: Set up Senly in an app. Options: `--agent <AGENT>`, `--dialect <DIALECT>`, `--dry-run`, `--framework <FRAMEWORK>`, `--git`, `--install`, `--migrate`, `--name <NAME>`, `--package-manager <NAME>`, `--redis <REDIS>`, `--tunnel`, `-y, --yes`.
  Examples: `npx @senly/cli init`, `npx @senly/cli init my-app`, `npx @senly/cli init --framework next --yes`, `npx @senly/cli init --dialect mysql --redis upstash --no-install --yes`, `npx @senly/cli init --agent claude --dry-run`.
- `npx @senly/cli doctor`: Check the Senly setup.
  Examples: `npx @senly/cli doctor --json`.
- `npx @senly/cli upgrade`: Rewrite app code for the changes between two Senly versions. Options: `--dry-run`, `--from <VERSION>`, `--to <VERSION>`, `-y, --yes`.
  Examples: `npx @senly/cli upgrade --dry-run`, `npx @senly/cli upgrade --from 1.2.0 --yes`.
- `npx @senly/cli studio`: Open Studio on the billing file. Options: `--open`, `--port <NUMBER>`, `--read-only`.
  Examples: `npx @senly/cli studio --read-only`, `npx @senly/cli studio --port 4985 --no-open`, `npx @senly/cli studio --config src/billing.ts`.
- `npx @senly/cli migrate`: Apply billing file changes to the database. Options: `--database <DATABASE>`, `--dry-run`, `--effects-digest <DIGEST>`, `--rename <VALUE>`, `--verbose`, `-y, --yes`.
  Examples: `npx @senly/cli migrate --dry-run`, `npx @senly/cli migrate --dry-run --verbose`, `npx @senly/cli migrate --database app --yes --effects-digest 1a2b3c4d5e6f7a8b`.
- `npx @senly/cli generate`: Write billing file changes to a migration file. Options: `--name <NAME>`, `-o, --output <PATH>`, `--rename <VALUE>`, `-y, --yes`.
  Examples: `npx @senly/cli generate --name add_invoices --yes`, `npx @senly/cli generate --output senly/migrations/init.sql --yes`.
- `npx @senly/cli rehash`: Recompute payer hashes after the instance secret changes.
- `npx @senly/cli listen`: Forward webhook events to the app. Options: `--forward-to <URL>`, `--secret <VALUE>`, `--timeout <DURATION>`, `--url <URL>`.
  Examples: `npx @senly/cli listen --forward-to http://localhost:3000/webhooks`, `npx @senly/cli listen --json --url http://localhost:3000`.
- `npx @senly/cli trigger <event>`: Send a test event through the running app. Options: `--allow-remote`, `--currency <CURRENCY>`, `--network <NETWORK>`, `--phone <PHONE>`, `--url <URL>`.
  Examples: `npx @senly/cli trigger payment.succeeded --currency KES --phone 0712345678`, `npx @senly/cli trigger payment.cancelled --currency USD --network base-sepolia`, `npx @senly/cli trigger customer.created --json`.
- `npx @senly/cli clocks create`: Create a test clock. Options: `--name <NAME>`, `--time <TIME>`, `--url <URL>`.
  Examples: `npx @senly/cli clocks create --name Renewals --time 2030-01-31`.
- `npx @senly/cli clocks list`: List test clocks. Options: `-n, --limit <NUMBER>`, `--url <URL>`.
  Examples: `npx @senly/cli clocks list -n 5 --json`.
- `npx @senly/cli clocks inspect <clock>`: Show a test clock. Options: `--timeout <DURATION>`, `--url <URL>`, `--wait`.
  Examples: `npx @senly/cli clocks inspect clock_1`, `npx @senly/cli clocks inspect clock_1 --wait --timeout 2m`.
- `npx @senly/cli clocks advance <clock>`: Advance a test clock. Options: `--next-event`, `--timeout <DURATION>`, `--to <TIME>`, `--url <URL>`, `--wait`.
  Examples: `npx @senly/cli clocks advance clock_1 --to 30d`, `npx @senly/cli clocks advance clock_1 --to 2030-02-15 --wait --timeout 1m`.
- `npx @senly/cli clocks outcomes add <clock> <outcomes>`: Queue outcomes for the next payments, refunds or payouts. Options: `--kind <NAME>`, `--url <URL>`.
  Examples: `npx @senly/cli clocks outcomes add clock_1 insufficient_funds,success`, `npx @senly/cli clocks outcomes add clock_1 success --kind refund`, `npx @senly/cli clocks outcomes add clock_1 insufficient_funds --kind payout`.
- `npx @senly/cli clocks pay <clock>`: Simulate an inbound payment transfer on a test clock. Options: `--amount <AMOUNT>`, `--asset <ASSET>`, `--attempt <ATTEMPT>`, `--network <NETWORK>`, `--payer <PAYER>`, `--reference <VALUE>`, `--url <URL>`.
  Examples: `npx @senly/cli clocks pay clock_1 --network mpesa --reference INV-0001 --amount 2500 --payer +254708000001`, `npx @senly/cli clocks pay clock_1 --network base-sepolia --asset USDC --reference INV-0001 --amount 1500 --payer 0x1111111111111111111111111111111111111111`.
- `npx @senly/cli clocks delete <clock>`: Delete a test clock and its customers. Options: `--url <URL>`, `-y, --yes`.
  Examples: `npx @senly/cli clocks delete clock_1`, `npx @senly/cli clocks delete clock_1 --yes`.
- `npx @senly/cli dev fund <address>`: Mint local test USDC to an EVM or Solana address. Options: `--amount <USDC>`, `--amount-base-units <UNITS>`, `--rpc-url <URL>`.
  Examples: `npx @senly/cli dev fund 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266`, `npx @senly/cli dev fund 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266 --amount 250`, `npx @senly/cli dev fund 6gb8RfLNmBn3dqKPJYS1mAFhgzVmsJLkTXXgGKH4n5aD --amount 250`.
- `npx @senly/cli dev pay <attempt>`: Send a local test USDC transfer for a payment attempt. Options: `--amount-base-units <UNITS>`, `--from <ADDRESS>`, `--rpc-url <URL>`, `--url <URL>`.
  Examples: `npx @senly/cli dev pay pat_01923f3a-7c2e-7000-8000-000000000001`, `npx @senly/cli dev pay pat_01923f3a-7c2e-7000-8000-000000000001 --amount-base-units 5000000`.
- `npx @senly/cli ai <task>`: Hand a billing task to a coding agent. Options: `--agent <NAME>`.
  Examples: `npx @senly/cli ai "Add a Pro plan at KES 2,500 per month"`, `npx @senly/cli ai "Add a yearly plan" --agent codex`.
- `npx @senly/cli agents add`: Add the Senly rules and skill to coding agent files. Options: `--agent <AGENT>`, `--mcp`, `-y, --yes`.
  Examples: `npx @senly/cli agents add --agent claude,codex --yes`.
- `npx @senly/cli agents list`: List coding agents and whether the project has Senly rules for them.
  Examples: `npx @senly/cli agents list --json`.
- `npx @senly/cli agents remove`: Remove the Senly rules and skill from coding agent files. Options: `--agent <AGENT>`, `-y, --yes`.
  Examples: `npx @senly/cli agents remove --agent codex --yes`.
- `npx @senly/cli agents run <task>`: Hand a billing task to a coding agent. Options: `--agent <NAME>`.
  Examples: `npx @senly/cli agents run "add a Pro plan at $20 a month"`, `npx @senly/cli agents run "add a yearly plan" --agent claude`.
- `npx @senly/cli mcp`: Start @senly/mcp auto-configured for this project. Options: `--allowed-origin <ORIGIN>`, `--audit-log <FILE>`, `--base-url <URL>`, `--host <HOST>`, `--mode <MODE>`, `--openapi-file <FILE>`, `--path <PATH>`, `--port <PORT>`, `--print-config <EDITOR>`, `--stateful`, `--transport <TRANSPORT>`.
  Examples: `npx @senly/cli mcp --mode dev --transport http --port 3845`, `npx @senly/cli mcp --print-config zed`.
- `npx @senly/cli paybill register-urls`: Register the paybill validation and confirmation URLs with M-PESA. Options: `--response-type <completed|cancelled>`.
  Examples: `npx @senly/cli paybill register-urls --response-type cancelled`.
- `npx @senly/cli providers status`: Check local provider settings and required packages.
  Examples: `npx @senly/cli providers status --json`.
- `npx @senly/cli providers accept-account <slug>`: Accept a changed receiving account for a provider network. Options: `--account <ADDRESS>`, `--actor <ID>`, `-y, --yes`.
  Examples: `npx @senly/cli providers accept-account base --actor alice`, `npx @senly/cli providers accept-account base --actor alice --yes --account 0x70997970C51812dc3A010C7d01b50e0d17dc79C8`.
- `npx @senly/cli telemetry status`: Show whether telemetry is on, and why.
- `npx @senly/cli telemetry enable`: Turn anonymous telemetry on for this machine.
- `npx @senly/cli telemetry disable`: Turn anonymous telemetry off for this machine.
- `npx @senly/cli help [command...]`: Show help for a command, list every command or search them. Options: `--all`.
  Examples: `npx @senly/cli help migrate`, `npx @senly/cli help clocks create`, `npx @senly/cli help --all --json`, `npx @senly/cli help search test clock`.
- `npx @senly/cli completion <shell>`: Print shell completion for bash, zsh or fish.
  Examples: `npx @senly/cli completion bash`, `npx @senly/cli completion zsh`, `npx @senly/cli completion fish`.

<!-- commands:end -->

- `NODE_ENV=development bunx @senly/studio ./src/billing.ts` opens Studio to inspect the data. Studio refuses to start with any other `NODE_ENV`.

Docs: https://beta.senly.dev/docs
