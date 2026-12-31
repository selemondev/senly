import { billing } from "./billing";

export async function startCheckout(priceId: string, orderId: string) {
	const session = await billing.checkout.sessions.create(
		{
			mode: "PAYMENT",
			customer_email: "buyer@example.com",
			line_items: [{ price_id: priceId, quantity: 1 }],
			checkout: { base_url: "https://shop.example.com" },
			success_url: "/thanks",
			cancel_url: "/cart",
		},
		{ idempotencyKey: orderId },
	);
	return { id: session.id, url: session.url };
}

export async function checkoutStatus(id: string) {
	const session = await billing.checkout.sessions.retrieve({ id });
	return session.status;
}
