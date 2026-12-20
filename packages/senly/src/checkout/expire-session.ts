import { ApiError, checkoutSessionNotPayableGuidance } from "@senly/errors";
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
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import {
	CANCELABLE_PAYMENT_INTENT_STATUSES,
	cancelUnsentPaymentIntentInTransaction,
	runCanceledInvoicePaymentIntentEffects,
	type VoidInvoiceWriter,
} from "@/core/invoices/void-invoice";
import type {
	CheckoutSessionResponse,
	CustomerDeleteResponse,
	CustomerResponse,
	EventResponse,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";

export const isCheckoutSessionOpen = (session: {
	status: string;
	expires_at: number;
}): boolean =>
	session.status === CheckoutSessionStatus.OPEN &&
	session.expires_at > nowUnix();

export const checkoutRefusal = (
	refused: Parameters<typeof checkoutSessionNotPayableGuidance>[0],
	message: string,
	status: 400 | 409 | 410,
	code = "CHECKOUT_SESSION_NOT_PAYABLE",
	extra: { expired_at?: number } = {},
): ApiError => {
	const error = new ApiError(message, code, status, {
		reason: refused.reason,
		...extra,
	});
	error.guidance = checkoutSessionNotPayableGuidance(refused);
	return error;
};

export const closedSessionRefusal = (
	session: {
		status: string;
		payment_intent_id: string | null;
		expires_at: number;
		updated_at: number | null;
	} | null,
): ApiError => {
	if (session?.status === CheckoutSessionStatus.COMPLETE) {
		return checkoutRefusal(
			{ reason: "complete" },
			session.payment_intent_id
				? "This checkout session is already paid."
				: "This checkout session is complete.",
			410,
		);
	}
	if (session && !isCheckoutSessionOpen(session)) {
		const expiredAt =
			session.status === CheckoutSessionStatus.EXPIRED
				? Math.min(session.updated_at ?? session.expires_at, session.expires_at)
				: session.expires_at;
		const at = new Date(expiredAt * 1000);
		return checkoutRefusal(
			{ reason: "expired", expiredAt: at },
			`This checkout session expired at ${at.toISOString()}.`,
			410,
			"CHECKOUT_SESSION_NOT_PAYABLE",
			{ expired_at: expiredAt },
		);
	}
	return checkoutRefusal(
		{ reason: "not_open" },
		"This checkout session is no longer open.",
		410,
	);
};

type DeletedGuestCustomer = {
	customer: CustomerResponse;
	deletion: CustomerDeleteResponse;
	event: EventResponse;
};

const deleteAbandonedGuestCustomer = async (
	context: PaymentContext & { requestId?: string },
	session: CheckoutSessionResponse,
	writer: VoidInvoiceWriter,
): Promise<DeletedGuestCustomer | null> => {
	const { internalAdapter } = context;
	const customerId = stripPrefix(session.customer_id);
	const customer = await internalAdapter.findCustomerById(customerId);
	if (!customer) return null;
	const deletion = await internalAdapter.deleteAbandonedGuestCustomer({
		customer_id: customerId,
		session_id: session.id,
		subscription_id: session.subscription_id ?? null,
	});
	if (!deletion) return null;
	const event = await internalAdapter.createEvent({
		type: EventsEnum.CUSTOMER_DELETED,
		data: {
			customer: { id: deletion.id, object: "customer", deleted: true },
		},
		object_type: "customer",
		object_id: deletion.id,
		api_version: writer.apiVersion,
		request_id: writer.requestId ?? undefined,
		idempotency_key: generateEventIdempotencyKey(
			EventsEnum.CUSTOMER_DELETED,
			customerId,
		),
	});
	await internalAdapter.createAuditLog({
		action: AuditAction.DELETE,
		object_type: "customer",
		object_id: customerId,
		changes: { before: customer },
		api_version: writer.apiVersion,
		...writer.audit,
	});
	return { customer, deletion, event };
};

const runDeletedGuestCustomerEffects = async (
	context: PaymentContext & { requestId?: string },
	guest: DeletedGuestCustomer,
) => {
	await runPostCommitEffects(
		{ context },
		{
			event: guest.event,
			scope: "checkout.session.expire.guest_customer",
			task: async () => {
				emitEvent(context, {
					type: "customer.deleted",
					data: buildEventData({
						domain: "customer",
						action: "deleted",
						resource: guest.customer,
						apiEvent: getApiEventMeta(guest.event),
						related: { deletion: guest.deletion },
					}),
				});
			},
		},
	);
};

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
				const canceledIntents = [];
				if (intent && intent.status !== PaymentIntentStatus.CANCELED) {
					if (!CANCELABLE_PAYMENT_INTENT_STATUSES.includes(intent.status)) {
						throw paymentInProgress;
					}
					const canceled = await cancelUnsentPaymentIntentInTransaction(
						context,
						intent,
						writer,
						"checkout_session_expired",
					);
					if (!canceled) throw paymentInProgress;
					canceledIntents.push(canceled);
				}
				const guest = await deleteAbandonedGuestCustomer(
					context,
					expired,
					writer,
				);
				return { session: expired, canceledIntents, abandoned, guest };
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
	if (result.guest) {
		await runDeletedGuestCustomerEffects(context, result.guest);
	}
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

const tryExpireSession = async (context: PaymentContext, id: string) => {
	try {
		await expireOpenCheckoutSession(
			context,
			stripPrefix(id),
			AuditActor.SYSTEM,
		);
		return true;
	} catch (error) {
		if (
			error instanceof ApiError &&
			(error.errorCode === "PAYMENT_IN_PROGRESS" ||
				error.errorCode === "SESSION_NOT_OPEN")
		)
			return false;
		throw error;
	}
};

export const releaseExpiredPaymentLinkSession = async (
	context: PaymentContext,
	linkId: string,
): Promise<boolean> => {
	const { findMany } = getAdapterOperations(context.adapter);
	const before = new Date(nowUnix() * 1000);
	const limit = 100;
	let after: string | undefined;
	for (;;) {
		const sessions = await findMany(
			"checkout_sessions",
			[
				{ field: "payment_link_id", value: stripPrefix(linkId) },
				{ field: "status", value: CheckoutSessionStatus.OPEN },
				{ field: "expires_at", value: before, operator: "lte" },
				{ field: "payment_intent_id", value: null, connector: "OR" },
				{
					field: "payment_intent_id",
					operator: "in",
					connector: "OR",
					value: {
						model: "payment_intents",
						field: "id",
						where: [
							{
								field: "status",
								operator: "in",
								value: [
									...CANCELABLE_PAYMENT_INTENT_STATUSES,
									PaymentIntentStatus.CANCELED,
								],
							},
						],
					},
				},
				...(after
					? [{ field: "id", value: after, operator: "gt" as const }]
					: []),
			],
			{ limit, select: ["id"], sortBy: { field: "id", direction: "asc" } },
		);
		for (const session of sessions) {
			if (await tryExpireSession(context, session.id)) return true;
		}
		if (sessions.length < limit) return false;
		after = sessions.at(-1)?.id;
	}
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
		if (await tryExpireSession(context, session.id)) {
			expired += 1;
		} else {
			deferred += 1;
		}
	}
	return { due: due.length, expired, deferred };
};
