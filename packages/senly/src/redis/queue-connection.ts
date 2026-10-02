import type { ConnectionOptions } from "bullmq";

// Returns `null` so startup fails instead of BullMQ silently falling back to localhost.
// STRUCTURAL: the raw client is whichever Redis surface the app configured; only ioredis has `options`.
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
