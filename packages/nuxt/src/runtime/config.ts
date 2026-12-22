import { createSenly, type SenlyOptions } from "@senly/core";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import { Pool } from "pg";

import { connectionUrl } from "./environment.js";

export type SenlyConfig = Omit<SenlyOptions, "database" | "redis"> & {
	database: "postgres";
};

type Options<Config extends SenlyConfig> = Omit<Config, "database"> &
	Pick<SenlyOptions, "database" | "redis">;
type Billing<Config extends SenlyConfig> = ReturnType<
	typeof createSenly<Options<Config>>
>;

export interface SenlyDefinition<Config extends SenlyConfig = SenlyConfig> {
	kind: "senly.config";
	create(): Promise<Billing<Config>>;
	start(client: Redis, basePath: string): Billing<Config>;
}

export function defineSenlyConfig<const Config extends SenlyConfig>(
	config: Config,
): SenlyDefinition<Config> {
	const { database, ...options } = config;
	if (database !== "postgres")
		throw new Error("The Senly Nuxt module requires PostgreSQL.");

	function start(
		borrowed?: Redis,
		basePath = options.basePath ?? "/api/billing",
	): Billing<Config> {
		if ((options.basePath ?? "/api/billing") !== basePath) {
			throw new Error(
				"Use the same basePath in the Nuxt and billing configurations.",
			);
		}
		const connectionString = connectionUrl("DATABASE_URL");
		const client =
			borrowed ?? new Redis(connectionUrl("REDIS_URL"), { lazyConnect: true });
		const pool = new Pool({ connectionString });
		const dispose = () => {
			if (!borrowed) client.disconnect();
			return pool.end();
		};
		try {
			const billing = createSenly<Options<Config>>({
				...options,
				basePath,
				database: pool,
				redis: ioRedisAdapter({ client }),
			});
			const onRedisError = () =>
				billing.logger.error("Redis connection failed.");
			client.on("error", onRedisError);
			pool.on("error", () =>
				billing.logger.error("PostgreSQL connection failed."),
			);
			const close = billing.close;
			let closing: Promise<void> | undefined;
			billing.close = () =>
				(closing ??= close().finally(() => {
					client.off("error", onRedisError);
					return dispose();
				}));
			return billing;
		} catch (error) {
			void dispose();
			throw error;
		}
	}
	return {
		kind: "senly.config",
		create: async () => start(),
		start,
	};
}
