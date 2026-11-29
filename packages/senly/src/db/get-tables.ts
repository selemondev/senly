import type { SenlyDBSchema } from "@/core/types/db/db.interface";

import {
	generateTableMetadata,
	type TableOverride,
} from "./canonical-table-metadata";

const one = (model: string, foreignKey: string) =>
	({ kind: "one", model, foreignKey }) as const;

const many = (model: string, foreignKey: string) =>
	({ kind: "many", model, foreignKey }) as const;

const tableOverrides = {
	customers: {
		relations: {
			checkoutSessions: many("checkout_sessions", "customerId"),
			discountRedemptions: many("discount_redemptions", "customerId"),
			invoices: many("invoices", "customerId"),
			paymentIntents: many("payment_intents", "customerId"),
			paymentMethods: many("payment_methods", "customerId"),
			subscriptions: many("subscriptions", "customerId"),
			transactions: many("transactions", "customerId"),
		},
		readOnly: ["deleted", "deletedAt"],
	},
	agent_identities: { key: "agentIdentities" },
	agent_authorization_policies: { key: "agentAuthorizationPolicies" },
	products: {
		relations: {
			prices: many("prices", "productId"),
		},
		readOnly: ["deleted", "deletedAt"],
	},
	prices: {
		relations: {
			checkoutSessionLineItems: many("checkout_session_line_items", "priceId"),
			invoiceLineItems: many("invoice_line_items", "priceId"),
			product: one("products", "productId"),
			subscriptionItems: many("subscription_items", "priceId"),
			tiers: many("price_tiers", "priceId"),
		},
	},
	price_tiers: {
		key: "priceTiers",
		order: 2,
		relations: {
			price: one("prices", "priceId"),
		},
		readOnly: ["id"],
	},
	payment_methods: {
		order: 2,
		relations: {
			customer: one("customers", "customerId"),
			invoices: many("invoices", "paymentMethodId"),
			subscriptions: many("subscriptions", "paymentMethodId"),
		},
		readOnly: ["deleted", "deletedAt"],
	},
	discounts: {
		relations: {
			customers: many("discount_customers", "discountId"),
			invoiceLineItems: many("invoice_line_items", "discountId"),
			prices: many("discount_prices", "discountId"),
			products: many("discount_products", "discountId"),
			redemptions: many("discount_redemptions", "discountId"),
			subscriptions: many("subscriptions", "discountId"),
		},
		readOnly: ["deleted", "deletedAt"],
	},
	discount_products: {
		key: "discountProducts",
		order: 2,
		relations: {
			discount: one("discounts", "discountId"),
			product: one("products", "productId"),
		},
		readOnly: ["id"],
	},
	discount_prices: {
		key: "discountPrices",
		order: 2,
		relations: {
			discount: one("discounts", "discountId"),
			price: one("prices", "priceId"),
		},
		readOnly: ["id"],
	},
	discount_customers: {
		key: "discountCustomers",
		order: 2,
		relations: {
			customer: one("customers", "customerId"),
			discount: one("discounts", "discountId"),
		},
		readOnly: ["id"],
	},
	discount_redemptions: {
		key: "discountRedemptions",
		order: 2,
		relations: {
			customer: one("customers", "customerId"),
			discount: one("discounts", "discountId"),
			invoice: one("invoices", "invoiceId"),
			subscription: one("subscriptions", "subscriptionId"),
		},
	},
	subscriptions: {
		relations: {
			customer: one("customers", "customerId"),
			discount: one("discounts", "discountId"),
			invoices: many("invoices", "subscriptionId"),
			items: many("subscription_items", "subscriptionId"),
			paymentIntents: many("payment_intents", "subscriptionId"),
			paymentMethod: one("payment_methods", "paymentMethodId"),
			schedules: many("subscription_schedules", "subscriptionId"),
			usageRecords: many("usage_records", "subscriptionId"),
		},
	},
	subscription_items: {
		key: "subscriptionItems",
		order: 2,
		relations: {
			price: one("prices", "priceId"),
			subscription: one("subscriptions", "subscriptionId"),
			usageRecords: many("usage_records", "subscriptionItemId"),
		},
	},
	usage_records: {
		key: "usageRecords",
		order: 3,
		relations: {
			price: one("prices", "priceId"),
			subscription: one("subscriptions", "subscriptionId"),
			subscriptionItem: one("subscription_items", "subscriptionItemId"),
		},
		readOnly: ["canceledAt"],
	},
	invoices: {
		relations: {
			customer: one("customers", "customerId"),
			discountRedemptions: many("discount_redemptions", "invoiceId"),
			lineItems: many("invoice_line_items", "invoiceId"),
			paymentIntents: many("payment_intents", "invoiceId"),
			paymentMethod: one("payment_methods", "paymentMethodId"),
			subscription: one("subscriptions", "subscriptionId"),
		},
		readOnly: [
			"finalizedAt",
			"paidAt",
			"voidedAt",
			"markedUncollectibleAt",
			"vatBasis",
		],
	},
	invoice_line_items: {
		key: "invoiceLineItems",
		order: 2,
		relations: {
			discount: one("discounts", "discountId"),
			invoice: one("invoices", "invoiceId"),
			price: one("prices", "priceId"),
			subscriptionItem: one("subscription_items", "subscriptionItemId"),
		},
		readOnly: ["id"],
	},
	events: {
		relations: {
			webHookDeliveries: many("webhook_deliveries", "eventId"),
		},
		readOnly: ["lastDeliveredAt"],
	},
	idempotency_records: { key: "idempotencyRecords" },
	webhook_endpoints: {
		key: "webHookEndpoints",
		relations: {
			webhookDeliveries: many("webhook_deliveries", "endpointId"),
		},
		readOnly: ["deleted", "deletedAt"],
	},
	webhook_deliveries: {
		key: "webHookDeliveries",
		order: 2,
		relations: {
			endpoint: one("webhook_endpoints", "endpointId"),
			event: one("events", "eventId"),
		},
		readOnly: ["deliveredAt"],
	},
	checkout_sessions: {
		key: "checkoutSessions",
		relations: {
			customer: one("customers", "customerId"),
			lineItems: many("checkout_session_line_items", "sessionId"),
			paymentIntent: one("payment_intents", "paymentIntentId"),
			subscription: one("subscriptions", "subscriptionId"),
		},
		readOnly: ["completedAt"],
	},
	checkout_session_line_items: {
		key: "checkoutSessionLineItems",
		order: 2,
		relations: {
			price: one("prices", "priceId"),
			session: one("checkout_sessions", "sessionId"),
		},
		readOnly: ["id"],
	},
	payment_intents: {
		key: "paymentIntents",
		relations: {
			customer: one("customers", "customerId"),
			invoice: one("invoices", "invoiceId"),
			subscription: one("subscriptions", "subscriptionId"),
			transactions: many("transactions", "paymentIntentId"),
		},
		readOnly: ["completedAt", "canceledAt"],
	},
	transactions: {
		order: 2,
		relations: {
			customer: one("customers", "customerId"),
			paymentIntent: one("payment_intents", "paymentIntentId"),
		},
	},
	payment_receipts: {
		key: "paymentReceipts",
		order: 2,
		relations: {
			matchedInvoice: one("invoices", "matchedInvoiceId"),
			paymentIntent: one("payment_intents", "paymentIntentId"),
			transactionRecord: one("transactions", "transactionRecordId"),
		},
	},
	provider_event_records: { key: "providerEventRecords" },
	agent_quotes: { key: "agentQuotes" },
	agent_orders: { key: "agentOrders" },
	audit_logs: { key: "auditLogs" },
	subscription_schedules: {
		key: "subscriptionSchedules",
		order: 2,
		relations: {
			customer: one("customers", "customerId"),
			subscription: one("subscriptions", "subscriptionId"),
		},
	},
	operator_approvals: { key: "operatorApprovals" },
	vat_bad_debt_reliefs: { key: "vatBadDebtReliefs" },
} satisfies Record<string, TableOverride>;

export const getTables = (): SenlyDBSchema =>
	generateTableMetadata(tableOverrides);
