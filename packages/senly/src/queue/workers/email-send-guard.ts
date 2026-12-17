import type { PublicLogger } from "@senly/logger";

import {
	acquireDuplicateWorkGuard,
	releaseDuplicateWorkGuard,
} from "@/core/redis";
import type { RedisClient } from "@/core/types/redis";

const EMAIL_SEND_GUARD_TTL_MS = 24 * 60 * 60_000;

const EMAIL_SENT = "sent";

export class UnconfirmedEmailDelivery extends Error {}

// A worker that dies mid-send keeps its claim, so the job fails instead of risking a second email.
export const sendEmailOnce = async <T>(
	options: { redis: RedisClient; logger: PublicLogger; jobId?: string },
	send: () => Promise<T>,
): Promise<T | undefined> => {
	const { redis, logger, jobId } = options;
	if (!jobId) return send();

	const guardOptions = {
		redis,
		logger,
		key: `coord:email:send:${jobId}`,
		ttlMs: EMAIL_SEND_GUARD_TTL_MS,
		fields: {
			queue: { queueName: "email", jobId, workerName: "email-worker" },
		},
	};
	const guard = await acquireDuplicateWorkGuard(guardOptions);
	if (guard.state === "contended") {
		if ((await redis.get<string>(guardOptions.key)) === EMAIL_SENT) {
			return undefined;
		}
		throw new Error(
			`Email job ${jobId} is already being sent by another worker`,
		);
	}

	let sent: T;
	try {
		sent = await send();
	} catch (error) {
		if (!(error instanceof UnconfirmedEmailDelivery))
			await releaseDuplicateWorkGuard(guardOptions, guard);
		throw error;
	}

	if (guard.state === "acquired") {
		try {
			await redis.set(guardOptions.key, EMAIL_SENT, EMAIL_SEND_GUARD_TTL_MS);
		} catch (error) {
			logger.warn("Could not mark the email job as sent", {
				...guardOptions.fields,
				outcome: "degraded",
				details: {
					error: error instanceof Error ? error.message : String(error),
				},
			});
		}
	}
	return sent;
};
