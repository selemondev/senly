import { billing } from "./billing";

export async function startCheckout(
	customerId: string,
	priceId: string,
	attemptId: string,
) {
	const baseURL = process.env.SENLY_URL;
	if (!baseURL) throw new Error("SENLY_URL is required");
	const checkout = await billing.checkout.sessions.create(
		{
			mode: "SUBSCRIPTION",
			customer_id: customerId,
			line_items: [{ price_id: priceId, quantity: 1 }],
			success_url: "/welcome",
			cancel_url: "/pricing",
			checkout: { base_url: baseURL },
		},
		{ idempotencyKey: `checkout-${customerId}-${priceId}-${attemptId}` },
	);
	return checkout.url;
}
