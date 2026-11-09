import { ApiError } from "@senly/errors";
import {
	AuditAction,
	AuditActor,
	CheckoutSessionMode,
	CheckoutSessionStatus,
	EventsEnum,
	PaymentIntentStatus,
} from "@senly/shared";

import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData, getApiEventMeta } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import {
	abandonCheckoutSubscriptionInTransaction,
	runAbandonedCheckoutSubscriptionEffects,
} from "@/core/checkout/subscription-checkout";
import { nowUnix } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import {
	CANCELABLE_PAYMENT_INTENT_STATUSES,
	cancelUnsentPaymentIntentInTransaction,
	runCanceledInvoicePaymentIntentEffects,
} from "@/core/invoices/void-invoice";
import type { CheckoutSessionResponse } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";

export const isCheckoutSessionOpen = (session: {
	status: string;
	expires_at: number;
}): boolean =>
	session.status === CheckoutSessionStatus.OPEN &&
	session.expires_at > nowUnix();

export const expireOpenCheckoutSession = async (
	context: PaymentContext & { requestId?: string },
	sessionId: string,
	actorType: AuditActor,
): Promise<CheckoutSessionResponse> => {
	const { internalAdapter } = context;
	const { result, event } = await atomicStateChange(
		context.adapter,
		internalAdapter,
		{
			execute: async () => {
				const before = await internalAdapter.findCheckoutSessionById(sessionId);
				if (
					before?.mode === CheckoutSessionMode.SUBSCRIPTION &&
					before.subscription_id
				) {
					await internalAdapter.lockSubscription(
						stripPrefix(before.subscription_id),
					);
				}
				const expired = await internalAdapter.expireCheckoutSession(sessionId);
				if (!expired) {
					const current =
						await internalAdapter.findCheckoutSessionById(sessionId);
					throw new ApiError(
						`Checkout session '${sessionId}' is already '${current?.status ?? "unknown"}' and cannot be expired`,
						"SESSION_NOT_OPEN",
						409,
						{ status: current?.status ?? null },
					);
				}

				const paymentInProgress = new ApiError(
					`A payment for checkout session '${sessionId}' is in progress or has succeeded; it cannot be expired.`,
					"PAYMENT_IN_PROGRESS",
					409,
				);
				const readIntent = async () =>
					expired.payment_intent_id
						? await internalAdapter.findPaymentIntentById(
								stripPrefix(expired.payment_intent_id),
							)
						: null;
				let intent = await readIntent();
				if (
					intent &&
					intent.status !== PaymentIntentStatus.CANCELED &&
					!CANCELABLE_PAYMENT_INTENT_STATUSES.includes(intent.status)
				) {
					throw paymentInProgress;
				}
				const writer = {
					apiVersion: context.version,
					requestId: context.requestId,
					audit: {
						actor_type: actorType,
						metadata: { request_id: context.requestId ?? null },
					},
				};
				const abandoned =
					expired.mode === CheckoutSessionMode.SUBSCRIPTION &&
					expired.subscription_id
						? await abandonCheckoutSubscriptionInTransaction(
								internalAdapter,
								expired.subscription_id,
								writer,
							)
						: null;
				if (abandoned) intent = await readIntent();
				if (!intent || intent.status === PaymentIntentStatus.CANCELED) {
					return { session: expired, canceledIntents: [], abandoned };
				}
				if (!CANCELABLE_PAYMENT_INTENT_STATUSES.includes(intent.status)) {
					throw paymentInProgress;
				}
				const canceled = await cancelUnsentPaymentIntentInTransaction(
					internalAdapter,
					intent,
					writer,
					"checkout_session_expired",
				);
				if (!canceled) throw paymentInProgress;
				return { session: expired, canceledIntents: [canceled], abandoned };
			},

			event: ({ session }) => ({
				type: EventsEnum.CHECKOUT_SESSION_EXPIRED,
				data: { checkout_session: session },
				object_type: "checkout_session",
				object_id: sessionId,
				api_version: context.version,
				request_id: context.requestId,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.CHECKOUT_SESSION_EXPIRED,
					sessionId,
				),
			}),

			afterEvent: async ({ result: { session }, event }) => {
				await internalAdapter.createAuditLog({
					action: AuditAction.UPDATE,
					actor_type: actorType,
					object_type: "checkout_session",
					object_id: sessionId,
					changes: {
						before: { status: CheckoutSessionStatus.OPEN },
						after: { status: session.status },
					},
					api_version: event.api_version,
					metadata: { request_id: context.requestId ?? null },
				});
			},
		},
	);

	await runPostCommitEffects(
		{ context },
		{
			event,
			scope: "checkout.session.expire",
			task: async () => {
				emitEvent(context, {
					type: "checkout_session.expired",
					data: buildEventData({
						domain: "checkout_session",
						action: "expired",
						resource: result.session,
						apiEvent: getApiEventMeta(event),
					}),
				});
			},
		},
	);
	await runCanceledInvoicePaymentIntentEffects(
		context,
		result.canceledIntents,
		"checkout_session_expired",
	);
	if (result.abandoned) {
		await runAbandonedCheckoutSubscriptionEffects(context, result.abandoned);
	}
	return result.session;
};

export const sweepExpiredCheckoutSessions = async (
	context: PaymentContext,
	now: Date,
	limit: number,
) => {
	const due = await context.internalAdapter.findExpiredCheckoutSessions(
		now,
		limit,
	);
	let expired = 0;
	let deferred = 0;
	for (const session of due) {
		try {
			await expireOpenCheckoutSession(
				context,
				stripPrefix(session.id),
				AuditActor.SYSTEM,
			);
			expired += 1;
		} catch (error) {
			if (
				error instanceof ApiError &&
				(error.errorCode === "PAYMENT_IN_PROGRESS" ||
					error.errorCode === "SESSION_NOT_OPEN")
			) {
				deferred += 1;
				continue;
			}
			throw error;
		}
	}
	return { due: due.length, expired, deferred };
};
