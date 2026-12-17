import type { ConnectionOptions } from "bullmq";
import type { RedisOptions } from "ioredis";

interface IoRedisClientLike {
	options:
		| {
				host?: string;
				port?: number;
				db?: number;
				username?: string;
				password?: string;
				tls?: RedisOptions["tls"];
		  }
		| undefined;
}

// STRUCTURAL: the raw client is whichever Redis surface the app configured; only ioredis has `options`.
export const resolveQueueConnection = (
	rawClient: unknown,
	explicit?: ConnectionOptions,
): ConnectionOptions | null => {
	if (explicit) return explicit;
	if (!(rawClient instanceof Object) || !("options" in rawClient)) return null;

	// SAFETY: rawClient is checked to be an object with an `options` property; all option fields are optional and validated below.
	const client = rawClient as IoRedisClientLike;
	const options = client.options;

	if (!options?.host || !options?.port) return null;

	return {
		host: options.host,
		port: options.port,
		db: options.db,
		username: options.username,
		password: options.password,
		tls: options.tls ? options.tls : undefined,
		maxRetriesPerRequest: null,
		enableReadyCheck: false,
	};
};
