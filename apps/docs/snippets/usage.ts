import { shared } from "@senlys/core";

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
		unit_amount: 5,
		currency: "KES",
		currency_options: {
			USD: { unit_amount: 1 },
		},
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
