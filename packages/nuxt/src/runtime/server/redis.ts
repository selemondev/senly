import type { Redis } from "ioredis";
import type { Storage } from "unstorage";
import redisDriver from "unstorage/drivers/redis";

import { connectionUrl } from "../environment.js";

export interface RedisMount {
	client: unknown;
	release?: () => Promise<void>;
}

export function resolveRedis(
	storage: Pick<Storage, "getMount" | "mount" | "unmount">,
	mount?: string,
): RedisMount {
	const name = mount ?? "senly";
	const { base, driver } = storage.getMount(name);
	if (!mount && !base) {
		// Keep Nitro clear() scoped away from queues, locks and other apps.
		const managed = redisDriver({
			base: "senly:kv",
			url: connectionUrl("REDIS_URL"),
			lazyConnect: true,
		});
		const client = managed.getInstance?.();
		storage.mount(name, managed);
		return {
			client,
			async release() {
				if (storage.getMount(name).driver === managed)
					await storage.unmount(name);
			},
		};
	}
	if (base !== name + ":" || driver.name !== "redis" || !driver.getInstance) {
		throw new Error(
			`Senly requires a Nitro Redis mount named "${name}". Check the storage driver for this environment.`,
		);
	}
	return { client: driver.getInstance() };
}

export function requireRedis(client: unknown): asserts client is Redis {
	if (
		!(client instanceof Object) ||
		!("eval" in client) ||
		!(client.eval instanceof Function) ||
		!("get" in client) ||
		!(client.get instanceof Function) ||
		!("set" in client) ||
		!(client.set instanceof Function) ||
		!("del" in client) ||
		!(client.del instanceof Function) ||
		!("options" in client) ||
		!(client.options instanceof Object) ||
		!("host" in client.options) ||
		!client.options.host ||
		!("port" in client.options) ||
		!client.options.port ||
		("keyPrefix" in client.options && client.options.keyPrefix)
	)
		throw new Error(
			"Senly requires a single ioredis connection without a keyPrefix.",
		);
}
