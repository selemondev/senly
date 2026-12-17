import { processWebhookOnce, verifyWebhookFromRequest } from "@senlys/webhooks";

import { redis, store } from "./webhook-redis";

type BillingEvent = { type: string; object_id: string | null };

export async function POST(request: Request) {
	const result = await verifyWebhookFromRequest<BillingEvent>(request, {
		secret: process.env.SENLY_WEBHOOK_SECRET!,
	});
	if (!result.ok) return new Response("Invalid webhook", { status: 400 });

	const outcome = await processWebhookOnce(
		result,
		{ store, scope: "paid-invoices" },
		async (event) => {
			if (event.type === "invoice.paid" && event.object_id) {
				await redis.sadd("paid-invoices", event.object_id);
			}
		},
	);

	return new Response(null, { status: outcome === "busy" ? 503 : 204 });
}
