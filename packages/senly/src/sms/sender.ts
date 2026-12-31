import { SenlyError } from "@senly/errors";
import type { SmsAdapter } from "@senly/sms";
import type { Queue } from "bullmq";
import * as z from "zod";

import type { NotificationJobData } from "../types/queues.interface";
import type { SealedBillingSms } from "./billing";
export type SmsJobData = NotificationJobData;
export type SmsQueueData = DirectSms | SealedBillingSms;
export type DirectSms =
	| (SmsJobData & { source: "plugin" })
	| (Extract<SmsJobData, { type: "usage_alert.threshold_reached" }> & {
			source: "usage_alert";
			usageAlertId: string;
	  });
export type SmsMessage = Readonly<{
	to: string;
	text: string;
	idempotencyKey: string;
}>;
export const smsSendResult = z.discriminatedUnion("type", [
	z.object({ type: z.literal("accepted") }),
	z.object({
		type: z.literal("not_sent"),
		retryAfterMs: z.int().nonnegative().optional(),
	}),
	z.object({ type: z.literal("rejected") }),
	z.object({ type: z.literal("unknown") }),
]);
export type SmsSendResult = z.infer<typeof smsSendResult>;
const smsSenderSchema = z.object({
	send: z.function(),
	handler: z.function().optional(),
});
export interface SmsSender {
	send(message: SmsMessage, signal?: AbortSignal): Promise<SmsSendResult>;
	handler?(request: Request): Promise<Response>;
}

export type SmsRegistration =
	| SmsSender
	| SmsAdapter
	| readonly [SmsAdapter, ...SmsAdapter[]];

const adapterSchema = z.object({
	id: z.string().regex(/^[a-z][a-z0-9-]*$/),
	key: z
		.string()
		.regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/)
		.optional(),
	connect: z.function(),
});

export function validateSmsRegistration(sms: SmsRegistration) {
	if (smsSenderSchema.safeParse(sms).success) return;
	const entries = Array.isArray(sms) ? sms : [sms];
	if (entries.length === 0)
		throw new SenlyError(
			"Configure sms with at least one provider or omit sms.",
		);
	const names = new Set<string>();
	for (const [index, item] of entries.entries()) {
		const result = adapterSchema.safeParse(item);
		if (!result.success || "send" in item) {
			if (Array.isArray(sms))
				throw new SenlyError(
					`Configure sms[${index}] with an SMS provider. Pass a ready-to-send client directly as sms.`,
				);
			throw new SenlyError(
				"Configure sms with a provider, a list of providers, or a sender with send() and an optional handler().",
			);
		}
		const { id, key } = result.data;
		const name = key ? id + ":" + key : id;
		if (names.has(name))
			throw new SenlyError(
				`Duplicate SMS provider "${name}". Give each account a distinct key.`,
			);
		names.add(name);
	}
}

export async function connectSms(
	registration: SmsRegistration,
	baseURL: string,
	queue: Queue,
	namespace: string,
): Promise<SmsSender> {
	if ("send" in registration) return registration;
	const providers = "connect" in registration ? [registration] : registration;
	const [{ createSms }, { redisSmsStorage }] = await Promise.all([
		import("@senly/sms"),
		import("./redis-storage"),
	]);
	return createSms({
		baseURL,
		providers,
		storage: redisSmsStorage(queue, namespace),
		failover: providers.length > 1,
	});
}

export const isSmsCallback = (request: Request, baseURL: string) => {
	const path = new URL(request.url).pathname;
	const prefix = new URL(baseURL).pathname.replace(/\/+$/, "") + "/sms/";
	return (
		path.startsWith(prefix) &&
		/^[a-z][a-z0-9-]*\/(?:[a-z][a-z0-9-]*\/)?status$/.test(
			path.slice(prefix.length),
		)
	);
};
