import { createLogContext } from "@senly/logger";

import type { EventResponse } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";

import { enqueueWebhookDeliveriesForEvent } from "./dispatch-webhooks";

// STRUCTURAL: `task` is awaited only for completion, and `Promise<void>` would reject tasks that resolve a value.
export const runPostCommitEffects = async (
	ctx: {
		context: PaymentContext & { requestId?: string };
		request?: Request;
	},
	options: {
		event?: Pick<EventResponse, "id"> | null;
		task?: () => Promise<unknown>;
		scope?: string;
	},
) => {
	// STRUCTURAL: either effect can reject with an arbitrary thrown value.
	const report = (effect: "webhook" | "task", error: unknown) => {
		const log = createLogContext({
			domain: "post_commit",
			action: options.scope ?? "general",
			request: {
				requestId: ctx.context.requestId ?? null,
			},
			event: {
				id: options.event?.id ?? null,
			},
			outcome: "failed",
		});
		log.error(error instanceof Error ? error : String(error), {
			scope: options.scope ?? "general",
			effect,
			error: {
				message: error instanceof Error ? error.message : String(error),
			},
		});
	};
	if (options.event) {
		try {
			await enqueueWebhookDeliveriesForEvent(options.event, ctx.context);
		} catch (error) {
			report("webhook", error);
		}
	}
	if (options.task) {
		try {
			await options.task();
		} catch (error) {
			report("task", error);
		}
	}
};
