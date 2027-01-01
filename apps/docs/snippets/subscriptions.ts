import { shared } from "@senlys/core";

import { billing } from "./billing";

const { ACTIVE, TRIALING } = shared.SubscriptionStatus;
const LIVE: string[] = [ACTIVE, TRIALING];
const PRO_PRICES = ["price_pro_month", "price_pro_year"];

export async function subscribe(customerId: string, yearly: boolean) {
	const price = yearly ? "price_pro_year" : "price_pro_month";
	const checkout = await billing.checkout.sessions.create(
		{
			mode: "SUBSCRIPTION",
			customer_id: customerId,
			checkout: { base_url: "https://shop.example.com" },
			line_items: [{ price_id: price, quantity: 1 }],
			success_url: "/welcome",
			cancel_url: "/pricing",
		},
		{ idempotencyKey: `subscribe-${customerId}-${price}` },
	);
	return checkout.url;
}

export async function getProPlan(customerId: string) {
	const { data } = await billing.subscriptions.list({
		customer_id: customerId,
	});
	return data.find(
		(sub) =>
			LIVE.includes(sub.status) &&
			sub.items.some((i) => PRO_PRICES.includes(i.price.id)),
	);
}

export async function cancelPro(customerId: string) {
	const sub = await getProPlan(customerId);
	if (!sub) return null;
	await billing.subscriptions.cancel({
		id: sub.id,
		cancel_at_period_end: true,
	});
	return new Date(sub.current_period_end * 1000);
}

export async function retryRenewal(invoiceId: string, attempt: number) {
	return billing.invoices.pay(
		{ id: invoiceId },
		{ idempotencyKey: `renewal-retry-${invoiceId}-${attempt}` },
	);
}
