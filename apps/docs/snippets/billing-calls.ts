import { shared } from "@senly/core";

import { billing } from "./billing";

export async function buyPro() {
	await billing.checkout.sessions.create({
		mode: "PAYMENT",
		customer_id: "cus_ada",
		line_items: [{ price_id: "price_pro", quantity: 1 }],
		success_url: "/welcome",
		cancel_url: "/pricing",
	});
}

export async function subscribe() {
	await billing.subscriptions.create({
		customer_id: "cus_ada",
		items: [{ price_id: "price_pro" }],
	});
}

export async function meterApiCalls() {
	await billing.meters.create({
		name: "API calls",
		slug: "api-calls",
		event_name: "api.request",
		aggregation: shared.UsageAggregation.COUNT,
	});
}

export async function buySeats() {
	await billing.subscriptions.create({
		customer_id: "cus_ada",
		items: [{ price_id: "price_team", quantity: 10 }],
	});
}
