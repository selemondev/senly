import type { ConnectionOptions } from "bullmq";

/**
 * Resolves the ioredis-compatible connection BullMQ needs: an explicit
 * `queueConnection`, else an ioredis client's `options`, else `null` so the caller
 * fails startup instead of BullMQ silently falling back to localhost.
 *
 * STRUCTURAL: the raw client is whichever Redis surface the application configured,
 * and only ioredis carries `options`, so no client type can be required here.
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
