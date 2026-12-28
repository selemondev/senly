import { AuditAction, AuditActor } from "@senly/shared";

import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData } from "@/core/api/utils/event-schema";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import { DEFAULT_VERSION } from "@/core/utils/version";

import {
	getWorkerApiEventMeta,
	getWorkerAuditMetadata,
	runWorkerPostCommitEffects,
} from "./shared";

export const emitRefundLifecycle = async <
	TResource extends Record<string, unknown>,
>(
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	change: {
		result: TResource;
		event: {
			id: string;
			type: string;
			object_type: string | null;
			object_id: string | null;
			api_version: string | null;
			request_id?: string | null;
		} | null;
	},
	options: {
		scope: string;
		runtimeType: string;
		action: string;
		objectId: string;
		outcome?: "succeeded" | "failed";
		error?: { name: string; message: string; code: string; statusCode: number };
		before?: TResource;
	},
) => {
	await runWorkerPostCommitEffects(
		context,
		change.event,
		options.scope,
		async () => {
			emitEvent(context, {
				type: options.runtimeType,
				data: buildEventData({
					domain: "refund",
					action: options.action,
					outcome: options.outcome ?? "succeeded",
					resource: change.result,
					apiEvent: getWorkerApiEventMeta(change.event),
					error: options.error ?? null,
				}),
			});

			await internalAdapter.createAuditLog({
				action: AuditAction.UPDATE,
				actor_type: AuditActor.SYSTEM,
				object_type: "refund",
				object_id: options.objectId,
				changes: options.before
					? { before: options.before, after: change.result }
					: { after: change.result },
				api_version: change.event?.api_version ?? DEFAULT_VERSION,
				...getWorkerAuditMetadata(change.event?.request_id),
			});
		},
	);
};
