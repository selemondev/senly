import { z } from "zod";

import {
	smsDelivery,
	smsMessage,
	SmsBodyTooLargeError,
	SmsBusyError,
	type SmsAdapter,
	type SmsMessage,
} from "./contract.js";
import { deadline, pool, report, waitFor } from "./execution.js";
import { merge } from "./lifecycle.js";
import { messages } from "./messages.js";
import { digest, registry } from "./registry.js";
import { smsId, type SmsStorage } from "./storage.js";
import { sender } from "./submit.js";

const duration = z.int().positive().max(2147483647);
const settings = z.strictObject({
	failover: z.boolean().default(false),
	concurrency: z.int().positive().default(32),
	queueLimit: z.int().nonnegative().default(256),
	timeoutMs: duration.default(15000),
	lookupCacheMs: z.int().nonnegative().default(1000),
	retentionDays: z.int().positive().max(1000000).default(30),
	retry: z
		.strictObject({
			attempts: z.int().positive().default(1),
			delayMs: duration.default(1000),
		})
		.prefault({}),
});
type Options = z.input<typeof settings> & {
	providers: readonly SmsAdapter[];
	retiredProviders?: readonly SmsAdapter[];
	baseURL: string;
	storage: SmsStorage;
};
export function createSms({
	providers,
	retiredProviders = [],
	baseURL,
	storage,
	...options
}: Options) {
	if (!storage) throw new TypeError("Supply SMS storage.");
	const policy = settings.parse(options);
	const routes = registry(baseURL, providers, retiredProviders);
	const send = sender(storage, routes, policy);
	const verify = pool(policy.concurrency, 0);
	const recipient = (to: string) => digest(smsMessage.shape.to.parse(to));
	const prune = () =>
		storage.prune(Date.now() - policy.retentionDays * 86400000, 256);
	let submissions = 0;
	let nextPruneAt = 0;
	let pruning = false;
	async function cleanup(provider: string) {
		pruning = true;
		try {
			await prune();
		} catch {
			report(
				"sms.prune",
				provider,
				"SMS_PRUNE_FAILED",
				"SMS retention cleanup failed. Retry messages.prune().",
			);
		} finally {
			pruning = false;
		}
	}
	return {
		route({ to }: { to: string }) {
			const { country, first, rest } = routes.resolve(to);
			return {
				country,
				provider: first.binding.provider,
				fallbacks: policy.failover
					? rest.map((item) => item.binding.provider)
					: [],
			};
		},
		async send(input: SmsMessage, signal?: AbortSignal) {
			const result = await send(input, signal);
			if (++submissions % 64 === 0 || Date.now() >= nextPruneAt) {
				nextPruneAt = Date.now() + 86400000;
				if (!pruning) void cleanup(result.provider);
			}
			return result;
		},
		messages: messages(storage, routes, policy, prune),
		suppressions: {
			has: (to: string) => storage.isSuppressed(recipient(to)),
			add: (to: string) => storage.setSuppressed(recipient(to), true),
			remove: (to: string) => storage.setSuppressed(recipient(to), false),
		},
		async handler(request: Request) {
			const connection = routes.forCallback(new URL(request.url));
			if (!connection?.transport.verifyWebhook)
				return new Response(null, { status: 404 });
			const verifyWebhook = connection.transport.verifyWebhook.bind(
				connection.transport,
			);
			const timer = deadline(policy.timeoutMs, request.signal);
			try {
				return await waitFor(
					verify(timer.signal, async () => {
						const verified = await verifyWebhook(request, timer.signal);
						timer.signal.throwIfAborted();
						if (!verified || !smsId.safeParse(verified.id).success)
							return new Response(null, { status: 400 });
						const record = await storage.read(verified.id);
						if (
							!record ||
							routes.forRecord(record) !== connection ||
							verified.attemptId !== record.attemptId
						)
							return new Response(null, { status: 404 });
						const delivery = smsDelivery.safeParse(verified.delivery);
						if (!delivery.success) return new Response(null, { status: 400 });
						const saved = await merge(storage, record, {
							type: "delivery",
							delivery: delivery.data,
						});
						return new Response(null, { status: saved ? 204 : 409 });
					}),
					timer.signal,
				);
			} catch (error) {
				if (error instanceof SmsBodyTooLargeError)
					return new Response(null, { status: 413 });
				if (error instanceof SmsBusyError || timer.signal.aborted)
					return new Response(null, { status: 503 });
				report(
					"sms.callback",
					connection.binding.provider,
					"SMS_CALLBACK_FAILED",
					"The SMS callback could not be processed.",
				);
				return new Response(null, { status: 500 });
			} finally {
				timer.clear();
			}
		},
	};
}
