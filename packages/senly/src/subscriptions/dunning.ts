import { transitionSubscription } from "@senly/machines/subscription/subscription.transition.machine";
import {
	AuditAction,
	AuditActor,
	CollectionMethod,
	EventsEnum,
	InvoiceStatus,
	SubscriptionStatus,
} from "@senly/shared";

import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData, getApiEventMeta } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { grantBenefitsForPurchase } from "@/core/benefits/grant-service";
import { emitCustomerStateChanged } from "@/core/benefits/state-changed";
import { stripPrefix } from "@/core/db/utils";
import {
	DUNNING_MAX_ATTEMPTS,
	dunningDelayAfterAttempt,
	enqueueEmail,
	enqueueSubscriptionRenewal,
	scheduleNextDunningAttempt,
} from "@/core/queue/queues/jobs";
import type {
	EventResponse,
	InvoiceResponse,
	PaymentIntentResponse,
	SubscriptionResponse,
} from "@/core/schemas";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import { getCurrentUnixTimestamp } from "@/core/utils/time";

export interface SubscriptionStatusChange {
	before: SubscriptionResponse;
	after: SubscriptionResponse;
	event: EventResponse;
}

export interface InvoicePaymentFailure {
	invoice: InvoiceResponse;
	event: EventResponse;
	error: { code: string; message: string };
	pastDue: SubscriptionStatusChange | null;
	dunningSubscriptionId: string | null;
}

const createSubscriptionUpdatedEvent = (
	internalAdapter: InternalAdapter,
	before: SubscriptionResponse,
	after: SubscriptionResponse,
	key: string,
	options: { apiVersion: string; requestId: string },
) =>
	internalAdapter.createEvent({
		type: EventsEnum.SUBSCRIPTION_UPDATED,
		data: {
			subscription: after,
			previous_attributes: { status: before.status },
		},
		object_type: "subscription",
		object_id: stripPrefix(after.id),
		api_version: options.apiVersion,
		request_id: options.requestId,
		idempotency_key: generateEventIdempotencyKey(
			EventsEnum.SUBSCRIPTION_UPDATED,
			key,
		),
	});

const markSubscriptionPastDue = async (
	internalAdapter: InternalAdapter,
	before: SubscriptionResponse,
	from: SubscriptionStatus.ACTIVE | SubscriptionStatus.TRIALING,
	invoice: InvoiceResponse,
	options: { apiVersion: string; requestId: string },
): Promise<SubscriptionStatusChange | null> => {
	const after = await internalAdapter.updateSubscriptionStatus(
		stripPrefix(before.id),
		{
			status: transitionSubscription(from, {
				type:
					from === SubscriptionStatus.TRIALING
						? "TRIAL_END_PAYMENT_FAILED"
						: "PAYMENT_FAILED",
			}),
		},
		[from],
	);
	if (!after) return null;
	const event = await createSubscriptionUpdatedEvent(
		internalAdapter,
		before,
		after,
		`${stripPrefix(after.id)}:past_due:${stripPrefix(invoice.id)}`,
		options,
	);
	await emitCustomerStateChanged(
		{
			internalAdapter,
			version: options.apiVersion,
			requestId: options.requestId,
		},
		after.customer_id,
	);
	return { before, after, event };
};

export const recordInvoicePaymentFailure = async (
	internalAdapter: InternalAdapter,
	paymentIntent: PaymentIntentResponse,
	options: {
		apiVersion: string;
		requestId: string;
		error: { code: string; message: string };
	},
): Promise<InvoicePaymentFailure | null> => {
	if (!paymentIntent.invoice_id) return null;
	const found = await internalAdapter.findInvoiceById(paymentIntent.invoice_id);
	if (
		!found ||
		found.status !== InvoiceStatus.OPEN ||
		stripPrefix(found.payment_intent_id ?? "") !== stripPrefix(paymentIntent.id)
	) {
		return null;
	}

	let invoice = found;
	let pastDue: SubscriptionStatusChange | null = null;
	let dunningSubscriptionId: string | null = null;
	if (
		found.subscription_id &&
		found.collection_method === CollectionMethod.CHARGE_AUTOMATICALLY
	) {
		const before = await internalAdapter.findSubscriptionById(
			found.subscription_id,
		);
		if (
			before?.status === SubscriptionStatus.ACTIVE ||
			before?.status === SubscriptionStatus.TRIALING
		) {
			pastDue = await markSubscriptionPastDue(
				internalAdapter,
				before,
				before.status,
				found,
				options,
			);
			if (pastDue) {
				invoice = await internalAdapter.updateInvoicePaymentAttempt(
					stripPrefix(found.id),
					{
						attempt_count: 1,
						next_payment_attempt:
							getCurrentUnixTimestamp() + dunningDelayAfterAttempt(1) / 1000,
					},
				);
				dunningSubscriptionId = pastDue.after.id;
			}
		} else if (before?.status === SubscriptionStatus.PAST_DUE) {
			dunningSubscriptionId = before.id;
		}
	}

	const event = await internalAdapter.createEvent({
		type: EventsEnum.INVOICE_PAYMENT_FAILED,
		data: { invoice, error: options.error },
		object_type: "invoice",
		object_id: stripPrefix(invoice.id),
		api_version: options.apiVersion,
		request_id: options.requestId,
		idempotency_key: generateEventIdempotencyKey(
			EventsEnum.INVOICE_PAYMENT_FAILED,
			`${stripPrefix(invoice.id)}:${stripPrefix(paymentIntent.id)}`,
		),
	});
	return {
		invoice,
		event,
		error: options.error,
		pastDue,
		dunningSubscriptionId,
	};
};

export const recordInvoiceAutoChargeRefusal = async (
	internalAdapter: InternalAdapter,
	invoiceId: string,
	options: {
		apiVersion: string;
		requestId: string;
		error: { code: string; message: string };
	},
): Promise<InvoicePaymentFailure | null> => {
	const found = await internalAdapter.stopOpenInvoiceAutoAdvance(
		stripPrefix(invoiceId),
	);
	if (!found) return null;

	let invoice = found;
	let pastDue: SubscriptionStatusChange | null = null;
	let dunningSubscriptionId: string | null = null;
	if (
		found.subscription_id &&
		found.collection_method === CollectionMethod.CHARGE_AUTOMATICALLY
	) {
		const before = await internalAdapter.findSubscriptionById(
			found.subscription_id,
		);
		if (
			before?.status === SubscriptionStatus.ACTIVE ||
			before?.status === SubscriptionStatus.TRIALING
		) {
			pastDue = await markSubscriptionPastDue(
				internalAdapter,
				before,
				before.status,
				found,
				options,
			);
			dunningSubscriptionId = pastDue?.after.id ?? null;
		} else if (before?.status === SubscriptionStatus.PAST_DUE) {
			dunningSubscriptionId = before.id;
		}
		if (dunningSubscriptionId) {
			invoice = await internalAdapter.updateInvoicePaymentAttempt(
				stripPrefix(found.id),
				{
					attempt_count: DUNNING_MAX_ATTEMPTS,
					next_payment_attempt:
						getCurrentUnixTimestamp() +
						dunningDelayAfterAttempt(DUNNING_MAX_ATTEMPTS) / 1000,
				},
			);
		}
	}

	const event = await internalAdapter.createEvent({
		type: EventsEnum.INVOICE_PAYMENT_FAILED,
		data: { invoice, error: options.error },
		object_type: "invoice",
		object_id: stripPrefix(invoice.id),
		api_version: options.apiVersion,
		request_id: options.requestId,
		idempotency_key: generateEventIdempotencyKey(
			EventsEnum.INVOICE_PAYMENT_FAILED,
			`${stripPrefix(invoice.id)}:${options.error.code}`,
		),
	});
	return {
		invoice,
		event,
		error: options.error,
		pastDue,
		dunningSubscriptionId,
	};
};

const runSubscriptionStatusChangeEffects = async (
	context: PaymentContext,
	change: SubscriptionStatusChange,
	scope: string,
) =>
	runPostCommitEffects(
		{ context },
		{
			event: change.event,
			scope,
			task: async () => {
				emitEvent(context, {
					type: "subscription.updated",
					data: buildEventData({
						domain: "subscription",
						action: "updated",
						resource: change.after,
						apiEvent: getApiEventMeta(change.event),
					}),
				});
				await context.internalAdapter.createAuditLog({
					action: AuditAction.UPDATE,
					actor_type: AuditActor.SYSTEM,
					object_type: "subscription",
					object_id: change.after.id,
					changes: { before: change.before, after: change.after },
					api_version: change.event.api_version ?? context.version,
					metadata: { request_id: change.event.request_id },
				});
			},
		},
	);

export const runInvoicePaymentFailureEffects = async (
	context: PaymentContext,
	failure: InvoicePaymentFailure | null,
) => {
	if (!failure) return;
	await runPostCommitEffects(
		{ context },
		{
			event: failure.event,
			scope: "invoice.payment_failed",
			task: async () => {
				emitEvent(context, {
					type: "invoice.payment_failed",
					data: buildEventData({
						domain: "invoice",
						action: "payment_failed",
						outcome: "failed",
						resource: failure.invoice,
						apiEvent: getApiEventMeta(failure.event),
						details: { error: failure.error },
					}),
				});
			},
		},
	);
	if (failure.pastDue) {
		await runSubscriptionStatusChangeEffects(
			context,
			failure.pastDue,
			"subscription.updated.past_due",
		);
	}

	const queues = context.internalQueues;
	if (!failure.dunningSubscriptionId || !queues) return;
	if (failure.pastDue) {
		await scheduleNextDunningAttempt(queues, {
			subscription_id: failure.dunningSubscriptionId,
			invoice_id: failure.invoice.id,
			attempt: failure.invoice.attempt_count + 1,
			max_attempts: DUNNING_MAX_ATTEMPTS,
		});
	}
	const customer = await context.internalAdapter.findCustomerById(
		failure.invoice.customer_id,
	);
	if (!customer?.email) return;
	await enqueueEmail(queues, {
		type: "invoice.payment_failed",
		to: customer.email,
		customer_id: failure.invoice.customer_id,
		data: {
			subscription_id: failure.dunningSubscriptionId,
			invoice_id: failure.invoice.id,
			attempt: failure.invoice.attempt_count,
			max_attempts: DUNNING_MAX_ATTEMPTS,
			error_code: failure.error.code,
		},
	});
};

export const restoreSubscriptionAfterPayment = async (
	internalAdapter: InternalAdapter,
	invoice: InvoiceResponse,
	options: { apiVersion: string; requestId: string },
): Promise<SubscriptionStatusChange | null> => {
	if (invoice.status !== InvoiceStatus.PAID || !invoice.subscription_id) {
		return null;
	}
	const before = await internalAdapter.findSubscriptionById(
		invoice.subscription_id,
	);
	if (
		before?.status !== SubscriptionStatus.PAST_DUE &&
		before?.status !== SubscriptionStatus.UNPAID &&
		before?.status !== SubscriptionStatus.INCOMPLETE
	) {
		return null;
	}
	const pending = await internalAdapter.findPendingSubscriptionInvoices(
		stripPrefix(before.id),
	);
	if (
		pending.some(
			(other) =>
				other.status === InvoiceStatus.OPEN &&
				other.collection_method === CollectionMethod.CHARGE_AUTOMATICALLY &&
				other.amount_due > 0,
		)
	) {
		return null;
	}
	const after = await internalAdapter.updateSubscriptionStatus(
		stripPrefix(before.id),
		{
			status: transitionSubscription(before.status, {
				type: "PAYMENT_SUCCEEDED",
			}),
		},
		[before.status],
	);
	if (!after) return null;
	await emitCustomerStateChanged(
		{
			internalAdapter,
			version: options.apiVersion,
			requestId: options.requestId,
		},
		after.customer_id,
	);
	return {
		before,
		after,
		event: await createSubscriptionUpdatedEvent(
			internalAdapter,
			before,
			after,
			`${stripPrefix(after.id)}:recovered:${stripPrefix(invoice.id)}`,
			options,
		),
	};
};

export const runSubscriptionRestoredEffects = async (
	context: PaymentContext,
	restored: SubscriptionStatusChange | null,
) => {
	if (!restored) return;
	await runSubscriptionStatusChangeEffects(
		context,
		restored,
		"subscription.updated.payment_recovered",
	);
	const productIds = [
		...new Set(restored.after.items.map((item) => item.price.product_id)),
	];
	if (productIds.length > 0) {
		await grantBenefitsForPurchase(context, {
			customerId: restored.after.customer_id,
			productIds,
			subscriptionId: restored.after.id,
		});
	}
	const periodEnd = restored.after.current_period_end;
	const queues = context.internalQueues;
	if (queues && periodEnd !== null && periodEnd <= getCurrentUnixTimestamp()) {
		const periodEndIso = new Date(periodEnd * 1000).toISOString();
		await enqueueSubscriptionRenewal(
			queues,
			{ subscription_id: restored.after.id, period_end: periodEndIso },
			{
				jobId: `sub-renew-${restored.after.id}-${periodEnd}-${restored.event.id}`,
			},
		);
	}
};
