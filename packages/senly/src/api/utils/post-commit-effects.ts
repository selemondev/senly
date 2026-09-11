import { createLogContext } from "@senly/logger";

import type { EventResponse } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";

import { enqueueWebhookDeliveriesForEvent } from "./dispatch-webhooks";

// STRUCTURAL: `task` is a caller-supplied post-commit side effect that is
// awaited only for completion and failure — its resolved value is discarded, and
// `Promise<void>` would reject the callers whose task happens to resolve a value.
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
	try {
		if (options.event) {
			await enqueueWebhookDeliveriesForEvent(options.event, ctx.context);
		}

		if (options.task) {
			await options.task();
		}
	} catch (error) {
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
			error: {
				message: error instanceof Error ? error.message : String(error),
			},
		});
	}
};
