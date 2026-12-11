import { createSenly, webhooks } from "@senly/core";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";

import { pool, redis } from "./db";

export async function startBilling(
	email: NonNullable<Parameters<typeof createSenly>[0]["email"]>,
) {
	const ed25519 = await webhooks.importSigningKey(
		process.env.WEBHOOK_SIGNING_KEY!,
	);
	return createSenly({
		database: pool,
		redis: ioRedisAdapter({ client: redis }),
		email,
		webhooks: {
			ed25519,
			timeoutMs: 20_000,
			alertEmail: "billing-ops@example.com",
		},
	});
}
