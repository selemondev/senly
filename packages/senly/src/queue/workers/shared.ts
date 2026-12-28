import { paymentErrorFor } from "@senly/errors";
import { paymentIntentLifecycle } from "@senly/machines/payment_intent/payment_intent.transition.machine";
import { refundLifecycle } from "@senly/machines/refund/refund.transition.machine";
import {
	AuditAction,
	AuditActor,
	EventsEnum,
	PaymentIntentStatus,
} from "@senly/shared";
import * as z from "zod";

import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { realClock, runWithClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import { IN_FLIGHT_PAYMENT_INTENT_STATUSES } from "@/core/invoices/void-invoice";
import { closeLiveAttempts } from "@/core/payments/attempts/attempt-rounds";
import { readIntentProviderState } from "@/core/payments/attempts/intent-provider-state";
import {
	neutralPaymentErrorSource,
	paymentErrorSource,
	type PaymentErrorRegistry,
} from "@/core/payments/provider-errors";
import type {
	EventResponse,
	PaymentIntentResponse,
	SubscriptionResponse,
} from "@/core/schemas";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import type {
	InternalAdapter,
	PaymentContext,
	SweepPage,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { ApiVersion } from "@/core/utils/version";
import { DEFAULT_VERSION } from "@/core/utils/version";

export const MARK_UNPAID = { type: "MARK_UNPAID" } as const;
export const DUNNING_EXHAUSTED_FAILABLE_STATUSES: PaymentIntentStatus[] = [
	PaymentIntentStatus.REQUIRES_CONFIRMATION,
];

export const PAYMENT_SUCCEEDED_SOURCES = paymentIntentLifecycle.sources({
	type: "PAYMENT_SUCCEEDED",
});
export const ATTEMPT_FAILED_SOURCES = paymentIntentLifecycle.sources({
	type: "ATTEMPT_FAILED",
});
export const REFUND_FAILED_SOURCES = refundLifecycle.sources({
	type: "REFUND_FAILED",
});

export const runWorkerPostCommitEffects = async <TTaskResult>(
	context: PaymentContext,
	event?: { id: string } | null,
	scope?: string,
	task?: () => Promise<TTaskResult>,
) => {
	await runPostCommitEffects(
		{ context },
		{
			event,
			scope,
			task,
		},
	);
};
export const getWorkerApiEventMeta = (
	event?: {
		id: string;
		type: string;
		object_type: string | null;
		object_id: string | null;
		api_version: string | null;
	} | null,
) =>
	event
		? {
				id: event.id,
				type: event.type,
				objectType: event.object_type ?? null,
				objectId: event.object_id ?? null,
				apiVersion: event.api_version ?? null,
			}
		: null;

export const getWorkerAuditMetadata = (requestId?: string | null) =>
	requestId ? { metadata: { request_id: requestId } } : {};

export const auditWorkerSubscription = async (
	store: InternalAdapter,
	event: EventResponse,
	before: SubscriptionResponse,
	after: SubscriptionResponse,
) => {
	await store.createAuditLog({
		action: AuditAction.UPDATE,
		actor_type: AuditActor.SYSTEM,
		object_type: "subscription",
		object_id: after.id,
		changes: { before, after },
		api_version: event.api_version ?? DEFAULT_VERSION,
		...getWorkerAuditMetadata(event.request_id),
	});
};

export const runWorkerResourceTransitionEffects = async <
	TResource extends Record<string, unknown>,
>(options: {
	context: PaymentContext;
	internalAdapter: InternalAdapter;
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
	};
	scope: string;
	runtimeType: string;
	domain: string;
	action: string;
	objectType: string;
	objectId: string;
	before?: TResource;
	auditAction?: AuditAction;
}) => {
	await runWorkerPostCommitEffects(
		options.context,
		options.change.event,
		options.scope,
		async () => {
			emitEvent(options.context, {
				type: options.runtimeType,
				data: buildEventData({
					domain: options.domain,
					action: options.action,
					resource: options.change.result,
					apiEvent: getWorkerApiEventMeta(options.change.event),
				}),
			});

			// Subscription workers write both snapshots in the transition transaction.
			if (options.objectType === "subscription") return;
			const auditApiVersion = options.change.event
				? (options.change.event.api_version ?? DEFAULT_VERSION)
				: DEFAULT_VERSION;

			await options.internalAdapter.createAuditLog({
				action: options.auditAction ?? AuditAction.UPDATE,
				actor_type: AuditActor.SYSTEM,
				object_type: options.objectType,
				object_id: options.objectId,
				changes: options.before
					? {
							before: options.before,
							after: options.change.result,
						}
					: {
							after: options.change.result,
						},
				api_version: auditApiVersion,
				...getWorkerAuditMetadata(options.change.event?.request_id),
			});
		},
	);
};

export const requireCustomer = async (
	internalAdapter: InternalAdapter,
	customerId: string,
) => {
	const customer = await internalAdapter.findCustomerById(customerId);
	if (!customer) {
		throw new Error(`Customer ${customerId} not found`);
	}

	return customer;
};

export const runOnRowClock = async <T>(
	internalAdapter: InternalAdapter,
	testClockId: string | null,
	fn: () => Promise<T>,
): Promise<T> =>
	runWithClock(await resolveRowClock(internalAdapter, testClockId), fn);

export interface FailedDunningPaymentIntent {
	paymentIntent: PaymentIntentResponse;
	previousStatus: PaymentIntentStatus;
	event: EventResponse;
}

export const failInvoiceOpenIntentsInTransaction = async (
	stores: {
		adapter: DBAdapter;
		internalAdapter: InternalAdapter;
		paymentRegistry?: PaymentErrorRegistry;
	},
	invoiceId: string,
	writer: { apiVersion: ApiVersion; requestId: string },
): Promise<FailedDunningPaymentIntent[]> => {
	const { adapter, internalAdapter } = stores;
	const linked = await internalAdapter.findPaymentIntentsByInvoice(invoiceId);
	if (
		linked.some((intent) =>
			IN_FLIGHT_PAYMENT_INTENT_STATUSES.includes(intent.status),
		)
	) {
		return [];
	}
	const failedIntents: FailedDunningPaymentIntent[] = [];
	for (const intent of linked) {
		if (!DUNNING_EXHAUSTED_FAILABLE_STATUSES.includes(intent.status)) continue;
		await internalAdapter.lockPaymentIntent(intent.id);
		const failed = await internalAdapter.updatePaymentIntentStatusIfCurrent(
			intent.id,
			DUNNING_EXHAUSTED_FAILABLE_STATUSES,
			{ status: PaymentIntentStatus.FAILED },
		);
		if (!failed) continue;
		await closeLiveAttempts({ adapter, internalAdapter }, intent.id, "FAIL");
		const refreshed =
			(await internalAdapter.findPaymentIntentById(failed.id)) ?? failed;
		const intentState = await readIntentProviderState(
			internalAdapter,
			refreshed.id,
		);
		const failureError =
			intentState.last_error ??
			paymentErrorFor(
				"unknown_error",
				realClock.now(),
				intentState.provider && stores.paymentRegistry
					? paymentErrorSource(stores.paymentRegistry, {
							provider: intentState.provider,
							network: refreshed.latest_attempt?.network,
						})
					: neutralPaymentErrorSource,
			);
		const event = await internalAdapter.createEvent({
			type: EventsEnum.PAYMENT_INTENT_FAILED,
			data: { payment_intent: refreshed, error: failureError },
			object_type: "payment_intent",
			object_id: refreshed.id,
			api_version: writer.apiVersion,
			request_id: writer.requestId,
			idempotency_key: generateEventIdempotencyKey(
				EventsEnum.PAYMENT_INTENT_FAILED,
				`${refreshed.id}:dunning_exhausted`,
			),
		});
		await internalAdapter.createAuditLog({
			action: AuditAction.UPDATE,
			actor_type: AuditActor.SYSTEM,
			object_type: "payment_intent",
			object_id: stripPrefix(refreshed.id),
			changes: {
				before: { status: intent.status },
				after: { status: PaymentIntentStatus.FAILED },
			},
			api_version: writer.apiVersion,
			...getWorkerAuditMetadata(writer.requestId),
		});
		failedIntents.push({
			paymentIntent: refreshed,
			previousStatus: intent.status,
			event,
		});
	}
	return failedIntents;
};

export const runDunningFailedIntentEffects = async (
	context: PaymentContext,
	failedIntents: FailedDunningPaymentIntent[],
) => {
	for (const failed of failedIntents) {
		await runWorkerPostCommitEffects(
			context,
			failed.event,
			"payment_intent.failed.dunning",
			async () => {
				emitEvent(context, {
					type: "payment_intent.failed",
					data: buildEventData({
						domain: "payment_intent",
						action: "failed",
						outcome: "failed",
						resource: failed.paymentIntent,
						apiEvent: getWorkerApiEventMeta(failed.event),
						details: { previousStatus: failed.previousStatus },
					}),
				});
			},
		);
	}
};

const sweepCursorSchema = z.object({ id: z.string().min(1) });

const warnSweepCursorFailure = (
	context: PaymentContext,
	sweep: string,
	action: "cursor_read_failed" | "cursor_write_failed",
	message: string,
	cause: unknown,
) => {
	context.logger.warn(message, {
		domain: "queue",
		action: `${sweep}.${action}`,
		outcome: "degraded",
		error:
			cause instanceof Error
				? { name: cause.name, message: cause.message }
				: { message: String(cause) },
		details: { operation: `${sweep}_sweep` },
	});
};

export const sweepDueRows = async <T extends { id: string }, TQueued = unknown>(
	context: PaymentContext,
	sweep: string,
	limit: number,
	find: (page: SweepPage) => Promise<T[]>,
	enqueue: (row: T) => Promise<TQueued>,
) => {
	const { redis } = context.options;
	const key = `sweep:${sweep}:cursor`;
	let after: string | undefined;
	try {
		after = sweepCursorSchema.safeParse(await redis.get(key)).data?.id;
	} catch (error) {
		warnSweepCursorFailure(
			context,
			sweep,
			"cursor_read_failed",
			"A sweep could not read its saved position; this run starts from the first due row",
			error,
		);
	}
	const page = await find({ limit, after });
	for (const row of page) {
		await enqueue(row);
	}
	const last = page.at(-1);
	try {
		if (last && page.length >= limit) {
			await redis.set(key, { id: stripPrefix(last.id) });
		} else {
			await redis.del(key);
		}
	} catch (error) {
		warnSweepCursorFailure(
			context,
			sweep,
			"cursor_write_failed",
			"A sweep could not save its position; the next run starts from the last saved position",
			error,
		);
	}
	return { due: page.length, enqueued: page.length };
};
