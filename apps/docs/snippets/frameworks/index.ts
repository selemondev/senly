import { Hono } from "hono";

import { billing } from "./billing";

const app = new Hono();

app.all("/api/billing/*", (c) => billing.handler(c.req.raw, c.env));

app.post("/checkout", async (c) => {
	const { customerId, priceId, attemptId } = await c.req.json();
	const baseURL = process.env.SENLY_URL;
	if (!baseURL) throw new Error("SENLY_URL is required");
	const session = await billing.checkout.sessions.create(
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
	return c.json({ url: session.url });
});

export default app;
