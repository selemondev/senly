import { basePath, definition } from "#senly/settings";

import { requireRedis, type RedisMount } from "./redis.js";

type Billing = ReturnType<typeof definition.start>;
let instance: Billing | undefined;

export function startBilling({ client, release }: RedisMount) {
	try {
		requireRedis(client);
		if (instance) throw new Error("Senly already started in this server.");
		if (definition?.kind !== "senly.config") {
			throw new Error(
				"Export defineSenlyConfig() as the default export of the billing file.",
			);
		}
		const billing = definition.start(client, basePath);
		instance = billing;
		return async () => {
			if (instance === billing) instance = undefined;
			try {
				await billing.close();
			} finally {
				if (release) await release();
				else if (client.status === "ready") client.stream?.unref();
				else if (client.status !== "wait" && client.status !== "end")
					client.disconnect();
			}
		};
	} catch (error) {
		void release?.();
		throw error;
	}
}

export function useSenly(): Billing {
	if (!instance)
		throw new Error("Call useSenly() after the Senly server plugin starts.");
	return instance;
}
