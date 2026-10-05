import { shared } from "@senly/core";

import { billing } from "./billing";

const { ACTIVE, TRIALING } = shared.SubscriptionStatus;
const LIVE: string[] = [ACTIVE, TRIALING];
const PRO_PRICES = ["price_pro_month", "price_pro_year"];

// Buyer picks Pro on the pricing page
export async function subscribe(customerId: string, yearly: boolean) {
	const price = yearly ? "price_pro_year" : "price_pro_month";
	const checkout = await billing.checkout.sessions.create({
		mode: "SUBSCRIPTION",
		customer_id: customerId,
		line_items: [{ price_id: price, quantity: 1 }],
		success_url: "/welcome",
		cancel_url: "/pricing",
	});
	return checkout.url;
}

// Gate Pro features: no live Pro plan, no access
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

// Buyer cancels; Pro stays on until the paid period ends
export async function cancelPro(customerId: string) {
	const sub = await getProPlan(customerId);
	if (!sub) return null;
	await billing.subscriptions.cancel({
		id: sub.id,
		cancel_at_period_end: true,
	});
	return new Date(sub.current_period_end * 1000);
}

// A renewal charge failed and its invoice is still open: ask the buyer to pay again
export async function retryRenewal(invoiceId: string) {
	return billing.invoices.pay({ id: invoiceId });
}
