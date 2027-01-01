import type { JsonValue } from "./api-reference";

export const checkoutBaseURL = "https://shop.example.com";

const item = {
	price_id: "price_0198d6b2-4c1e-7a3f-9b2d-6e8f1a2c3d4e",
	quantity: 1,
};
const checkoutDiscount = { code: "WELCOME10", percent_off: 10 };
const switchCurrency = "KES";
const phases = [{ items: [item] }];
const tiers = [
	{ up_to: 100, unit_amount: 20 },
	{ up_to: null, unit_amount: 10 },
];
const meterEvent = {
	external_customer_id: "user-42",
	event_name: "api_request",
	idempotency_key: "0198d6b2-4c1e-7a3f-9b2d-6e8f1a2c3d4e",
};
const reporting = {
	currency: "USD",
	amount: 1200,
	rate: "1.00",
	source: "accounting",
	date: "2026-12-01",
};
const actor = "operator-42";

const bodies = new Map<string, JsonValue>(
	Object.entries<JsonValue>({
		accountBalance: {},
		"subscriptionItems.seats.assign": { external_seat_id: "employee-42" },
		"paymentIntents.cancel": {
			cancellation_reason: "Customer canceled the order",
		},
		"refunds.cancel": { cancellation_reason: "Duplicate request" },
		"payouts.cancel": { cancellation_reason: "Incorrect destination" },
		"licenseKeys.validate": { key: "replace-with-customer-license-key" },
		"checkout.sessions.reportTransactionByPublicToken": {
			tx_id: "0x" + "a1".repeat(32),
		},
		"pay.reportTransaction": { tx_id: "0x" + "a1".repeat(32) },
		"agents.identities.create": { name: "Procurement assistant" },
		"agents.identities.update": { name: "Office supplies assistant" },
		"agents.orders.approve": {
			approved_by_type: "human",
			approved_by_id: actor,
		},
		"agents.orders.reject": {
			rejected_by_type: "human",
			rejected_by_id: actor,
			reason: "Order exceeds the equipment budget",
		},
		"agents.policies.update": { active: false },
		"benefits.create": {
			type: "CUSTOM",
			name: "Priority support",
			slug: "priority-support",
		},
		"benefits.update": { name: "Weekend support" },
		"checkout.sessions.switchCurrencyByPublicToken": {
			currency: switchCurrency,
		},
		"checkout.sessions.applyDiscountByPublicToken": {
			code: checkoutDiscount.code,
		},
		"customers.update": { first_name: "Elena", last_name: "Brooks" },
		"discounts.create": checkoutDiscount,
		"discounts.update": { active: false },
		"invoiceItems.update": { quantity: 2 },
		"invoices.update": { days_until_due: 14 },
		"invoices.vatBadDebtRelief": {
			actor,
			note: "Invoice remains unpaid after collection attempts",
		},
		"licenseKeys.update": { limit_activations: 3 },
		"meterEvents.create": meterEvent,
		"meterEvents.batch": { events: [meterEvent] },
		"meters.create": {
			name: "API requests",
			slug: "api-requests",
			event_name: "api_request",
			aggregation: "COUNT",
		},
		"meters.update": { name: "API requests per month" },
		"operatorApprovals.approve": { actor },
		"operatorApprovals.cancel": { actor },
		"pay.initiate": { phone_number: "+254708000001" },
		"paymentIntents.update": { description: "Invoice INV-1042" },
		"paymentIntents.confirm": { phone_number: "+254708000001" },
		"paymentIntents.externalReversals.create": {
			actor,
			provider_reference: "REV-1042",
		},
		"paymentLinks.update": { allow_promotion_codes: true },
		"paymentMethods.update": { metadata: { label: "Work phone" } },
		"paymentReceipts.resolve": {
			actor,
			action: "apply_to_attempt",
			payment_attempt: "pat_0198d6b2-4c1e-7a3f-9b2d-6e8f1a2c3d4e",
			note: "Matched the payment reference",
		},
		"prices.tiers.create": { tiers },
		"prices.tiers.replace": { tiers },
		"prices.update": { active: false },
		"products.update": { name: "Growth plan" },
		"refunds.process": {},
		"subscriptionItems.update": { quantity: 3 },
		"subscriptionSchedules.update": { phases },
		"subscriptions.update": { items: [{ ...item, quantity: 2 }] },
		"subscriptions.cancel": { cancel_at_period_end: true },
		"subscriptions.pause": { pause_behavior: "KEEP_AS_DRAFT" },
		"testClocks.create": { name: "Monthly renewals", frozen_time: 1893456000 },
		"testClocks.advance": { next_event: true },
		"testClocks.queueOutcomes": {
			outcomes: [
				{ kind: "payment", network: "mpesa", outcome: "insufficient_funds" },
			],
		},
		"testClocks.simulateTransfer": {
			network: "mpesa",
			account: "INV-1042",
			amount: 150000,
			payer: "+254708000001",
		},
		"usageAlerts.update": { limit: 10000 },
		"webhooks.update": { enabled_events: ["invoice.paid"] },
		"webhooks.rotateSecret": { expires_in_hours: 24 },
		"x402Payments.keep": { actor, note: "Verified the buyer received access" },
	}),
);

export function isExampleObject(
	value: JsonValue | undefined,
): value is Record<string, JsonValue> {
	return value instanceof Object && !Array.isArray(value);
}

export function requestExample(
	method: string,
	sample: JsonValue | undefined,
): JsonValue | undefined {
	const body = bodies.get(method);
	if (body !== undefined) return body;
	if (method.endsWith(".reporting.set")) return reporting;
	if (!isExampleObject(sample)) return sample;
	switch (method) {
		case "agents.orders.createCheckoutSession":
			return {
				...sample,
				success_url: "/orders/complete",
				cancel_url: "/orders",
			};
		case "agents.policies.create":
			return {
				...sample,
				name: "Office supplies",
				limits: [{ currency: "KES", max_amount: 150000 }],
			};
		case "checkout.sessions.create":
			return {
				...sample,
				customer_email: "elena@acme.test",
				allow_promotion_codes: true,
				checkout: { base_url: checkoutBaseURL },
			};
		case "creditNotes.create":
			return { ...sample, amount: 1200 };
		case "customers.limitUsage.change":
			return { ...sample, add: 1 };
		case "paymentLinks.create":
			return { ...sample, checkout: { base_url: checkoutBaseURL } };
		case "paymentReceipts.reassignCredit":
			return {
				...sample,
				actor,
				note: "Corrected the customer on the receipt",
			};
		case "prices.create":
			return { ...sample, currency: "KES", unit_amount: 150000 };
		case "subscriptionSchedules.create":
			return { ...sample, phases };
		case "subscriptions.create":
			return { ...sample, items: [item] };
		case "usageAlerts.create":
			return {
				customer_id: sample.customer_id!,
				meter_id: sample.meter_id!,
				limit: 10000,
				thresholds: [{ type: "PERCENT", value: 80 }],
				channels: ["email"],
			};
		case "usageRecords.create":
			return { ...sample, idempotency_key: meterEvent.idempotency_key };
		default:
			return sample;
	}
}

function fillExampleFields(
	sample: Record<string, JsonValue>,
	fields: Record<string, JsonValue>,
) {
	for (const [key, value] of Object.entries(fields)) {
		if (key in sample) sample[key] = value;
	}
}

export function checkoutExample(
	sample: Record<string, JsonValue>,
	method?: string,
): JsonValue {
	const session = sample.object === "checkout_session";
	const link = sample.object === "payment_link";
	if (!session && !link && sample.object !== "payment_options") return sample;
	const switched = method === "checkout.sessions.switchCurrencyByPublicToken";
	const discounted = method === "checkout.sessions.applyDiscountByPublicToken";
	const subtotal = switched ? 150000 : 1200;
	const reduction = discounted
		? (subtotal * checkoutDiscount.percent_off) / 100
		: 0;
	const discount = {
		...checkoutDiscount,
		type: "PERCENTAGE",
		name: null,
		amount_off: null,
	};
	fillExampleFields(sample, {
		trial_period_days: null,
		ends_at: null,
		purchase_limit: null,
		test_clock_id: null,
		subscription_id: null,
		discount_code_id: null,
		discount_id: null,
		completed_at: null,
		expires_at: 1795686400,
		amount_subtotal: subtotal,
		amount_discount: reduction,
		amount_tax: 0,
		amount_total: subtotal - reduction,
		discounts: discounted ? [{ ...discount, amount: reduction }] : [],
		discount: discounted ? discount : null,
		payment: null,
	});
	if (session && "mode" in sample) {
		fillExampleFields(sample, { payment_link_id: null });
		if (method === "checkout.sessions.expire")
			fillExampleFields(sample, { status: "EXPIRED" });
		if (switched) {
			fillExampleFields(sample, {
				currency: switchCurrency,
				alternate_currencies: [sample.currency ?? "USD"],
			});
		}
	}
	if (Array.isArray(sample.line_items)) {
		for (const line of sample.line_items) {
			if (!isExampleObject(line)) continue;
			fillExampleFields(line, {
				price_id: item.price_id,
				description: "Workshop ticket",
				amount: subtotal,
				unit_amount: subtotal,
				discount_amount: reduction,
				tax_amount: 0,
				billing_interval: null,
				billing_interval_count: null,
			});
		}
	}
	return sample;
}
