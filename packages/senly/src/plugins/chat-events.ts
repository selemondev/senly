import { isUniqueConstraintViolation } from "@/core/idempotency";

import {
	defineSenlyJob,
	type SenlyPluginContext,
	type SenlyPluginEventData,
} from "./types";

export interface ChatEvent {
	name: string;
	data: SenlyPluginEventData;
	options: { objectType: string; objectId: string; idempotencyKey: string };
}

const publish = async (
	{ name, data, options }: ChatEvent,
	ctx: SenlyPluginContext,
) => {
	try {
		await ctx.events.emit(name, data, options);
	} catch (error) {
		if (!isUniqueConstraintViolation(error)) throw error;
		const prior = await ctx.internalAdapter.findEventByIdempotencyKey(
			options.idempotencyKey,
		);
		if (prior?.type !== name || prior.object_id !== options.objectId)
			throw error;
	}
};

export const retryChatEvent = defineSenlyJob<ChatEvent>({ handler: publish });

// Retry only the event after an irreversible provider action or terminal state change.
export const publishChatEvent = async (
	ctx: SenlyPluginContext,
	name: string,
	data: SenlyPluginEventData,
	options: ChatEvent["options"],
) => {
	const event = { name, data, options };
	try {
		await publish(event, ctx);
	} catch (error) {
		const job = await ctx.jobs.enqueue("retryChatEvent", event, {
			jobId: "event-" + options.idempotencyKey.replaceAll(":", "-"),
			delay: 1000,
			attempts: 8,
			backoff: { type: "exponential", delay: 5000 },
		});
		if (!job) throw error;
	}
};
