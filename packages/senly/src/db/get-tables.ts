import type { SenlyDBSchema } from "@/core/types/db/db.interface";

import { generateTableMetadata } from "./canonical-table-metadata";

const modelKeys = {
	agent_identities: "agentIdentities",
	agent_authorization_policies: "agentAuthorizationPolicies",
	price_tiers: "priceTiers",
	discount_products: "discountProducts",
	discount_prices: "discountPrices",
	discount_customers: "discountCustomers",
	discount_redemptions: "discountRedemptions",
	subscription_items: "subscriptionItems",
	usage_records: "usageRecords",
	invoice_line_items: "invoiceLineItems",
	idempotency_records: "idempotencyRecords",
	webhook_endpoints: "webHookEndpoints",
	webhook_deliveries: "webHookDeliveries",
	checkout_sessions: "checkoutSessions",
	checkout_session_line_items: "checkoutSessionLineItems",
	payment_intents: "paymentIntents",
	payment_receipts: "paymentReceipts",
	provider_event_records: "providerEventRecords",
	agent_quotes: "agentQuotes",
	agent_orders: "agentOrders",
	audit_logs: "auditLogs",
	subscription_schedules: "subscriptionSchedules",
	operator_approvals: "operatorApprovals",
	vat_bad_debt_reliefs: "vatBadDebtReliefs",
} satisfies Record<string, string>;

export const getTables = (): SenlyDBSchema => generateTableMetadata(modelKeys);
