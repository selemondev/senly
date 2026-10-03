import { billing } from "./billing";

type Redirects = { success_url: string; cancel_url: string };
type MeterEvent = Parameters<typeof billing.meterEvents.create>[0];

export async function buyPro(
	customer_id: string,
	price_id: string,
	redirects: Redirects,
) {
	await billing.checkout.sessions.create({
		mode: "PAYMENT",
		customer_id,
		line_items: [{ price_id }],
		...redirects,
	});
}

export async function subscribe(customer_id: string, price_id: string) {
	await billing.subscriptions.create({
		customer_id,
		items: [{ price_id }],
		trial_period_days: 14,
	});
}

export async function trackApiCall(
	external_customer_id: string,
	event: Omit<MeterEvent, "event_name" | "external_customer_id">,
) {
	await billing.meterEvents.create({
		event_name: "api.request",
		external_customer_id,
		...event,
	});
}

export async function addSeats(customer_id: string, price_id: string) {
	await billing.subscriptions.create({
		customer_id,
		items: [{ price_id, quantity: 10 }],
	});
}
