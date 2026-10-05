import { shared } from "@senly/core";

import { billing } from "./billing";

export async function setupApiBilling(productId: string) {
	const meter = await billing.meters.create({
		name: "API calls",
		slug: "api-calls",
		event_name: "api.call",
		aggregation: shared.UsageAggregation.COUNT,
	});
	return billing.prices.create({
		product_id: productId,
		meter_id: meter.id,
		type: "METERED",
		pricing_model: "PER_UNIT",
		usage_aggregation: "COUNT",
		unit_amount: 5, // KES 0.05 per call, in cents
		billing_interval: "MONTH",
		billing_interval_count: 1,
	});
}

export async function onApiRequest(
	userId: string,
	requestId: string,
	path: string,
) {
	await billing.meterEvents.create({
		external_customer_id: userId,
		event_name: "api.call",
		properties: { path },
		idempotency_key: requestId,
	});
}

// Usage page: 48,210 calls x KES 0.05 = KES 2,410.50 on the next invoice
export async function usageSoFar(meterId: string, customerId: string) {
	const now = new Date();
	const usage = await billing.meters.usage({
		id: meterId,
		customer_id: customerId,
		period_start: new Date(now.getFullYear(), now.getMonth()),
		period_end: now,
	});
	return usage.billable_usage;
}
