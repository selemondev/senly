import type { ConnectionOptions } from "bullmq";

/**
 * Redis capability boundary for BullMQ.
 *
 * The normalized `RedisClient` contract (rate limiting, coordination) is
 * satisfied by any Redis surface, including the Upstash REST client. BullMQ,
 * however, requires an ioredis-compatible connection. This helper resolves that
 * connection explicitly and refuses to guess:
 *
 *  - an explicit `queueConnection` is used verbatim;
 *  - otherwise an ioredis raw client's `options` (host/port) is used;
 *  - otherwise `null`, and the caller must fail startup rather than silently
 *    letting BullMQ fall back to a default localhost instance.
 *
 * STRUCTURAL: the raw client is whichever Redis surface the application
 * configured — ioredis, Upstash REST, or a custom adapter — and only ioredis
 * carries the `options` read below, so no client type can be required here.
 */
export const resolveQueueConnection = (
	rawClient: unknown,
	explicit?: ConnectionOptions,
): ConnectionOptions | null => {
	if (explicit) return explicit;

	const options = (
		rawClient as
			| {
					options?: {
						host?: string;
						port?: number;
						password?: string;
						tls?: unknown;
					};
			  }
			| null
			| undefined
	)?.options;

	if (!options?.host || !options?.port) return null;

	return {
		host: options.host,
		port: options.port,
		password: options.password,
		tls: options.tls ? {} : undefined,
		maxRetriesPerRequest: null,
		enableReadyCheck: false,
	};
};
