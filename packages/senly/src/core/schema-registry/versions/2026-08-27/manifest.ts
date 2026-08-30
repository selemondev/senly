/**
 * Version manifest: 2026-08-27 — the base (and current) release.
 *
 * A single complete layer: nothing has shipped yet, so there is no history to
 * preserve and every table is declared under `added`. This pin compiles under
 * CURRENT portability rules — the baseline repairs it carries (identifier
 * lengths, partial-index predicates, arithmetic-free invoice checks) are part
 * of that contract, not grandfathered exceptions.
 *
 * Billing-correctness fixes included here:
 * - prices: price_recurring_fields_check gains its METERED branch (the
 *   previous definition made METERED prices uninsertable).
 * - refunds: terminal freeze on SUCCEEDED, matching payment_intents.
 * - customer_meter_credits: immutable() — granted credits are never revised.
 * - payment_intents / transactions / subscriptions / payment_receipts:
 *   updatedAt is runtime-maintained like the rest of the schema.
 */
import { defineTableVersionManifest } from "../../versioning.js";

export default defineTableVersionManifest({
	version: "2026-08-27",
	added: [
		"customers",
		"agent_identities",
		"agent_authorization_policies",
		"products",
		"prices",
		"price_tiers",
		"payment_methods",
		"discounts",
		"discount_products",
		"discount_prices",
		"discount_customers",
		"discount_redemptions",
		"subscriptions",
		"subscription_items",
		"usage_records",
		"meters",
		"usage_events",
		"invoices",
		"invoice_line_items",
		"events",
		"idempotency_records",
		"webhook_endpoints",
		"webhook_deliveries",
		"checkout_sessions",
		"checkout_session_line_items",
		"session_events",
		"payment_intents",
		"transactions",
		"payment_receipts",
		"provider_event_records",
		"agent_quotes",
		"agent_orders",
		"agent_order_approvals",
		"audit_logs",
		"subscription_schedules",
		"refunds",
		"ledger_entries",
		"benefits",
		"product_benefits",
		"benefit_grants",
		"license_keys",
		"license_key_activations",
		"customer_meter_credits",
		"customer_meter_credit_balances",
		"customer_meter_credit_consumptions",
		"subscription_seats",
		"benefit_fulfillments",
		"benefit_oauth_links",
		"benefit_files",
	],
});
