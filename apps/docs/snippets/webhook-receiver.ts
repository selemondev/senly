import { webhooks } from "@senly/core";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";

import { redis } from "./db";

const store = ioRedisAdapter({ client: redis });

export async function receive<Event>(
	request: Request,
	save: (event: Event) => Promise<void>,
) {
	const result = await webhooks.verifyWebhookFromRequest<Event>(request, {
		endpointId: process.env.SENLY_ENDPOINT_ID!,
		publicKeys: [process.env.WEBHOOK_PUBLIC_KEY!],
	});
	if (!result.ok) return new Response(null, { status: 400 });

	const outcome = await webhooks.processWebhookOnce(
		result,
		{ store, scope: "order-fulfillment" },
		save,
	);
	return new Response(null, { status: outcome === "busy" ? 503 : 204 });
}
