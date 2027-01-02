import { transitionSubscription } from "@senly/machines/subscription/subscription.transition.machine";
import {
	AuditAction,
	AuditActor,
	EventsEnum,
	InvoiceStatus,
	SubscriptionStatus,
} from "@senly/shared";

import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData, getApiEventMeta } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { grantBenefitsForPurchase } from "@/core/benefits/grant-service";
import {
	deliverBenefitWork,
	recordBenefitWork,
} from "@/core/benefits/recovery";
import { emitCustomerStateChanged } from "@/core/benefits/state-changed";
import { now } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import { finalizedInvoiceNumber } from "@/core/invoices/invoice-number";
import {
	promptAttemptReference,
	wasPromptSent,
} from "@/core/payments/attempts/attempt-rounds";
import { currencySupportsPushPrompt } from "@/core/providers/catalog";
import {
	enqueueEmail,
	scheduleDunningAttemptAt,
	scheduleDunningReminder,
} from "@/core/queue/queues/jobs";
import type {
	EventResponse,
	InvoiceResponse,
	PaymentIntentResponse,
	SubscriptionResponse,
} from "@/core/schemas";
import { billingSmsEnabled, enqueueBillingSms } from "@/core/sms/billing";
import type { PluginHookDeliveryRecord } from "@/core/types/context";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import { buildInvoicePaymentUrl } from "@/core/utils/checkout-links";

import { canApplySubscriptionEvent } from "./lifecycle";
import type { ResolvedDunningConfig, RetryClass } from "./retry-policy";
import {
	applyDunningOverride,
	classifyRetryCode,
	dunningEndAt,
	dunningEpisodeEnd,
	dunningReminderAt,
	dunningReminderLeadMs,
	maxDunningAttempts,
	planNextRetry,
} from "./retry-policy";
import { resolveBillingTimeZone } from "./zoned-time";

export interface SubscriptionStatusChange {
	benefitWork?: PluginHookDeliveryRecord;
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
	retryClass: RetryClass;
	attempt: number | null;
	nextAttemptAt: Date | null;
	episodeEnd: Date;
	zone: string;
	config: ResolvedDunningConfig;
}

export type DunningPolicy = {
	config: ResolvedDunningConfig;
	defaultTimeZone: string | undefined;
};

export const dunningPolicyOf = (context: PaymentContext): DunningPolicy => ({
	config: context.dunning,
	defaultTimeZone: context.options.billingTimeZone,
});

const toUnixSeconds = (at: Date): number => Math.floor(at.getTime() / 1000);

export const findSentPromptTimes = async (
	internalAdapter: InternalAdapter,
	invoiceId: string,
): Promise<Date[]> => {
	const sent: Date[] = [];
	for (const intent of await internalAdapter.findPaymentIntentsByInvoice(
		invoiceId,
	)) {
		const attempts = await internalAdapter.listPaymentAttemptsForIntent(
			intent.id,
		);
		let countedAttempt = false;
		for (const attempt of attempts) {
			if (
				attempt.flow === "PUSH_PROMPT" &&
				(attempt.sent_at !== null || promptAttemptReference(attempt) !== null)
			) {
				sent.push(attempt.sent_at ?? attempt.created_at);
				countedAttempt = true;
			}
		}
		if (
			!countedAttempt &&
			attempts.length === 0 &&
			(await wasPromptSent(internalAdapter, intent))
		) {
			sent.push(new Date(intent.created_at * 1000));
		}
	}
	return sent;
};

export const resolveInvoiceDunningState = async (
	internalAdapter: InternalAdapter,
	invoiceId: string,
	policy: DunningPolicy,
): Promise<{
	zone: string;
	startedAt: Date | null;
	lastFailureCode: string | null;
	cursor: number | undefined;
	remindedAttempt: number | null;
	nextAt: number | null | undefined;
	config: ResolvedDunningConfig;
}> => {
	const state = await internalAdapter.findInvoiceDunningState(
		stripPrefix(invoiceId),
	);
	return {
		zone: resolveBillingTimeZone({
			customerTimeZone: state?.billing_time_zone ?? undefined,
			defaultTimeZone: policy.defaultTimeZone,
		}),
		startedAt: state?.dunning_started_at ?? null,
		lastFailureCode: state?.last_failure_code ?? null,
		cursor: state?.attempt_count,
		remindedAttempt: state?.dunning_reminded_attempt ?? null,
		nextAt:
			state?.next_payment_attempt === undefined
				? undefined
				: state.next_payment_attempt === null
					? null
					: toUnixSeconds(state.next_payment_attempt),
		config: applyDunningOverride(policy.config, state?.dunning),
	};
};

export const settleCloseRetryReminder = async (
	internalAdapter: InternalAdapter,
	invoice: InvoiceResponse,
	config: ResolvedDunningConfig,
) => {
	if (currencySupportsPushPrompt(invoice.currency)) return;
	const attempt = invoice.attempt_count + 1;
	if (
		invoice.next_payment_attempt === null ||
		attempt > maxDunningAttempts(config) ||
		invoice.next_payment_attempt * 1000 - now().getTime() >
			dunningReminderLeadMs(config)
	) {
		return;
	}
	await internalAdapter.claimInvoiceDunningReminder(
		stripPrefix(invoice.id),
		attempt,
	);
};

export const invoicePaymentLink = async (
	context: PaymentContext,
	invoiceId: string,
): Promise<string | null> => {
	if (!context.baseURL) return null;
	const token = await context.internalAdapter.ensureInvoicePaymentToken(
		stripPrefix(invoiceId),
	);
	return token
		? buildInvoicePaymentUrl(new URL(context.baseURL).origin, token)
		: null;
};

export const scheduleDunningFollowUps = async (
	context: PaymentContext,
	queues: InternalQueues,
	subscriptionId: string,
	invoice: InvoiceResponse,
) => {
	const { config, zone, startedAt, lastFailureCode, cursor, nextAt } =
		await resolveInvoiceDunningState(
			context.internalAdapter,
			invoice.id,
			dunningPolicyOf(context),
		);
	const maxAttempts = maxDunningAttempts(config);
	const next = nextAt === undefined ? invoice.next_payment_attempt : nextAt;
	if (next === null) return;
	const attempt = (cursor ?? invoice.attempt_count) + 1;
	const at = new Date(next * 1000);
	await scheduleDunningAttemptAt(
		queues,
		{
			subscription_id: subscriptionId,
			invoice_id: invoice.id,
			attempt: Math.min(attempt, maxAttempts + 1),
			max_attempts: maxAttempts,
		},
		at,
	);
	const remindAt = dunningReminderAt({
		at,
		zone,
		invoiceId: invoice.id,
		currency: invoice.currency,
		startedAt,
		lastFailureCode,
		config,
	});
	if (attempt > maxAttempts || !remindAt || remindAt <= now()) return;
	await scheduleDunningReminder(
		queues,
		{ subscription_id: subscriptionId, invoice_id: invoice.id, attempt },
		remindAt,
	);
};

const createSubscriptionUpdatedEvent = async (
	internalAdapter: InternalAdapter,
	before: SubscriptionResponse,
	after: SubscriptionResponse,
	key: string,
	options: { apiVersion: string; requestId: string },
) => {
	const event = await internalAdapter.createEvent({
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

	await internalAdapter.createAuditLog({
		action: AuditAction.UPDATE,
		actor_type: AuditActor.SYSTEM,
		object_type: "subscription",
		object_id: after.id,
		changes: { before: before, after: after },
		api_version: event.api_version ?? options.apiVersion,
		metadata: { request_id: event.request_id },
	});
	return event;
};
export const markSubscriptionPastDue = async (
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

type InvoiceFailureOptions = {
	apiVersion: string;
	requestId: string;
	error: { code: string; message: string };
	dunning: DunningPolicy;
	attemptId?: string | null;
};

const recordInvoiceChargeFailure = async (
	internalAdapter: InternalAdapter,
	found: InvoiceResponse,
	options: InvoiceFailureOptions,
	charge: {
		spentAttempt: number | null;
		claimAttempt: boolean;
		failureKey: string;
	},
): Promise<InvoicePaymentFailure> => {
	const failedAt = now();
	const state = await resolveInvoiceDunningState(
		internalAdapter,
		found.id,
		options.dunning,
	);
	const { config } = state;
	let invoice = found;
	let cursor = state.cursor ?? found.attempt_count;
	const priorNext =
		state.nextAt === undefined ? found.next_payment_attempt : state.nextAt;
	let pastDue: SubscriptionStatusChange | null = null;
	let dunningSubscriptionId: string | null = null;
	let retryClass = classifyRetryCode(options.error.code);
	let nextAttemptAt: Date | null = null;
	let episodeEnd = dunningEpisodeEnd(state.startedAt ?? failedAt, config);
	if (found.subscription_id && found.due_date === null) {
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
				cursor = 1;
				invoice = await internalAdapter.updateInvoicePaymentAttempt(
					stripPrefix(found.id),
					{
						attempt_count: 1,
						next_payment_attempt: priorNext,
					},
				);
				dunningSubscriptionId = pastDue.after.id;
			}
		} else if (before?.status === SubscriptionStatus.PAST_DUE) {
			dunningSubscriptionId = before.id;
		}
	}

	if (
		charge.claimAttempt &&
		dunningSubscriptionId &&
		charge.spentAttempt !== null &&
		cursor < charge.spentAttempt
	) {
		cursor = charge.spentAttempt;
		invoice = await internalAdapter.updateInvoicePaymentAttempt(
			stripPrefix(invoice.id),
			{
				attempt_count: charge.spentAttempt,
				next_payment_attempt: priorNext,
			},
		);
	}
	const { spentAttempt } = charge;
	const collectionCharge =
		pastDue !== null ||
		(currencySupportsPushPrompt(invoice.currency) &&
			state.startedAt !== null &&
			!state.lastFailureCode) ||
		(spentAttempt !== null && spentAttempt === Math.max(cursor, 1));
	if (dunningSubscriptionId && collectionCharge && cursor === 0) {
		cursor = 1;
		invoice = await internalAdapter.updateInvoicePaymentAttempt(
			stripPrefix(invoice.id),
			{
				attempt_count: 1,
				next_payment_attempt: priorNext,
			},
		);
	}
	const attempt = collectionCharge ? cursor : null;
	if (dunningSubscriptionId && !collectionCharge) {
		nextAttemptAt =
			priorNext === null ||
			!invoice.auto_advance ||
			cursor >= maxDunningAttempts(config)
				? null
				: new Date(priorNext * 1000);
	} else if (dunningSubscriptionId) {
		const invoiceId = stripPrefix(invoice.id);
		const startedAt =
			(await internalAdapter.startInvoiceDunning(invoiceId, failedAt)) ??
			failedAt;
		const retry = {
			attempt: cursor,
			failedAt,
			firstFailureAt: startedAt,
			zone: state.zone,
			invoiceId,
			config,
			sentPrompts: await findSentPromptTimes(internalAdapter, invoiceId),
		};
		const plan = planNextRetry({ ...retry, code: options.error.code });
		retryClass = plan.retryClass;
		episodeEnd = plan.episodeEnd;
		if (plan.retryClass === "stop") {
			await internalAdapter.stopOpenInvoiceAutoAdvance(invoiceId);
		}
		const scheduled =
			plan.retryClass === "stop"
				? planNextRetry({ ...retry, code: null }).nextAttemptAt
				: plan.nextAttemptAt;
		if (scheduled === null) {
			invoice = await internalAdapter.updateInvoicePaymentAttempt(invoiceId, {
				attempt_count: Math.max(cursor, maxDunningAttempts(config)),
				next_payment_attempt: toUnixSeconds(
					dunningEndAt(plan.episodeEnd, failedAt),
				),
			});
		} else if (plan.retryClass === "provider" && cursor > 0) {
			invoice =
				(await internalAdapter.refundInvoiceDunningAttempt(
					invoiceId,
					cursor,
					scheduled,
				)) ??
				(await internalAdapter.findInvoiceById(invoiceId)) ??
				invoice;
		} else {
			invoice = await internalAdapter.updateInvoicePaymentAttempt(invoiceId, {
				attempt_count: cursor,
				next_payment_attempt: toUnixSeconds(scheduled),
			});
		}
		nextAttemptAt = plan.retryClass === "stop" ? null : scheduled;
		await settleCloseRetryReminder(internalAdapter, invoice, config);
	}

	await internalAdapter.recordInvoiceFailureCode(
		stripPrefix(invoice.id),
		options.error.code,
	);
	const event = await internalAdapter.createEvent({
		type: EventsEnum.INVOICE_PAYMENT_FAILED,
		data: { invoice, error: options.error },
		object_type: "invoice",
		object_id: stripPrefix(invoice.id),
		api_version: options.apiVersion,
		request_id: options.requestId,
		idempotency_key: generateEventIdempotencyKey(
			EventsEnum.INVOICE_PAYMENT_FAILED,
			`${stripPrefix(invoice.id)}:${charge.failureKey}`,
		),
	});
	return {
		invoice,
		event,
		error: options.error,
		pastDue,
		dunningSubscriptionId,
		retryClass,
		attempt,
		nextAttemptAt,
		episodeEnd,
		zone: state.zone,
		config,
	};
};

export const recordInvoicePaymentFailure = async (
	internalAdapter: InternalAdapter,
	paymentIntent: PaymentIntentResponse,
	options: InvoiceFailureOptions,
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
	const attemptKey = options.attemptId ?? paymentIntent.latest_attempt?.id;
	const spentAttempt = options.attemptId
		? ((await internalAdapter.findPaymentAttempt?.(options.attemptId))
				?.dunning_attempt ??
			(await internalAdapter.findPaymentIntentDunningAttempt(paymentIntent.id)))
		: await internalAdapter.findPaymentIntentDunningAttempt(paymentIntent.id);
	return recordInvoiceChargeFailure(internalAdapter, found, options, {
		spentAttempt,
		claimAttempt: false,
		failureKey: attemptKey
			? `${stripPrefix(paymentIntent.id)}:${stripPrefix(attemptKey)}`
			: `${stripPrefix(paymentIntent.id)}:${options.requestId}`,
	});
};

export const recordUnstartedInvoiceChargeFailure = async (
	internalAdapter: InternalAdapter,
	invoice: InvoiceResponse,
	attempt: number,
	options: InvoiceFailureOptions,
): Promise<InvoicePaymentFailure> =>
	recordInvoiceChargeFailure(internalAdapter, invoice, options, {
		spentAttempt: attempt,
		claimAttempt: true,
		failureKey: options.requestId,
	});

export const recordInvoiceAutoChargeRefusal = async (
	internalAdapter: InternalAdapter,
	invoiceId: string,
	options: {
		apiVersion: string;
		requestId: string;
		error: { code: string; message: string };
		dunning: DunningPolicy;
	},
): Promise<InvoicePaymentFailure | null> => {
	await internalAdapter.lockInvoiceWithOwners(invoiceId);
	const found = await internalAdapter.stopOpenInvoiceAutoAdvance(
		stripPrefix(invoiceId),
	);
	if (!found) return null;

	const failedAt = now();
	const state = await resolveInvoiceDunningState(
		internalAdapter,
		found.id,
		options.dunning,
	);
	const { config } = state;
	let invoice = found;
	let pastDue: SubscriptionStatusChange | null = null;
	let dunningSubscriptionId: string | null = null;
	let episodeEnd = dunningEpisodeEnd(state.startedAt ?? failedAt, config);
	if (found.subscription_id && found.due_date === null) {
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
			const physicalId = stripPrefix(found.id);
			const startedAt =
				(await internalAdapter.startInvoiceDunning(physicalId, failedAt)) ??
				failedAt;
			const maxAttempts = maxDunningAttempts(config);
			const lastAttempt = planNextRetry({
				code: null,
				attempt: maxAttempts,
				failedAt,
				firstFailureAt: startedAt,
				zone: state.zone,
				invoiceId: physicalId,
				config,
			});
			episodeEnd = lastAttempt.episodeEnd;
			invoice = await internalAdapter.updateInvoicePaymentAttempt(physicalId, {
				attempt_count: maxAttempts,
				next_payment_attempt: toUnixSeconds(
					lastAttempt.nextAttemptAt ??
						dunningEndAt(lastAttempt.episodeEnd, failedAt),
				),
			});
		}
	}

	await internalAdapter.recordInvoiceFailureCode(
		stripPrefix(invoice.id),
		options.error.code,
	);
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
		retryClass: classifyRetryCode(options.error.code),
		attempt: invoice.attempt_count,
		nextAttemptAt: null,
		episodeEnd,
		zone: state.zone,
		config,
	};
};

export const runSubscriptionStatusChangeEffects = async (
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
	if (!queues) return;
	if (failure.dunningSubscriptionId)
		await scheduleDunningFollowUps(
			context,
			queues,
			failure.dunningSubscriptionId,
			failure.invoice,
		);
	const email =
		failure.config.emails.paymentFailed && failure.dunningSubscriptionId;
	const sms = billingSmsEnabled(context, "invoicePaymentFailed");
	if (!email && !sms) return;
	const customer = await context.internalAdapter.findCustomerById(
		failure.invoice.customer_id,
	);
	if (
		!customer ||
		(!(email && customer.email) && !(sms && customer.phone_number))
	)
		return;
	const notice = {
		type: "invoice.payment_failed" as const,
		customer_id: failure.invoice.customer_id,
		data: {
			subscription_id: failure.invoice.subscription_id,
			invoice_id: failure.invoice.id,
			invoice_number: finalizedInvoiceNumber(failure.invoice),
			amount_due: failure.invoice.amount_due,
			currency: failure.invoice.currency,
			payment_link: await invoicePaymentLink(context, failure.invoice.id),
			attempt: currencySupportsPushPrompt(failure.invoice.currency)
				? null
				: failure.attempt,
			max_attempts: maxDunningAttempts(failure.config),
			error_code: failure.error.code,
			retry_class: failure.retryClass,
			next_attempt_at:
				failure.nextAttemptAt &&
				!currencySupportsPushPrompt(failure.invoice.currency)
					? toUnixSeconds(failure.nextAttemptAt)
					: null,
			episode_end: toUnixSeconds(failure.episodeEnd),
			time_zone: failure.zone,
		},
	};
	await Promise.all([
		sms &&
			enqueueBillingSms(
				context,
				notice,
				`payment-failed-${failure.event.id}`,
				customer,
			),
		email &&
			customer.email &&
			enqueueEmail(queues, {
				...notice,
				to: customer.email,
				data: { ...notice.data, subscription_id: email },
			}),
	]);
};

export async function notifySubscriptionUnpaid(
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	invoice: InvoiceResponse,
	subscriptionId: string,
	maxAttempts: number,
	email: boolean,
) {
	const sms = billingSmsEnabled(context, "subscriptionUnpaid");
	if (!email && !sms) return;
	const customer = await internalAdapter.findCustomerById(invoice.customer_id);
	if (
		!customer ||
		(!(email && customer.email) && !(sms && customer.phone_number))
	)
		return;
	const notice = {
		type: "subscription.unpaid" as const,
		customer_id: invoice.customer_id,
		data: {
			subscription_id: subscriptionId,
			invoice_id: invoice.id,
			invoice_number: finalizedInvoiceNumber(invoice),
			amount_due: invoice.amount_due,
			currency: invoice.currency,
			payment_link:
				invoice.status === InvoiceStatus.UNCOLLECTIBLE
					? null
					: await invoicePaymentLink(context, invoice.id),
			max_attempts: maxAttempts,
		},
	};
	const key = `sub-unpaid-${stripPrefix(subscriptionId)}-${stripPrefix(invoice.id)}`;
	await Promise.all([
		sms && enqueueBillingSms(context, notice, key, customer),
		email &&
			customer.email &&
			enqueueEmail(
				queues,
				{ ...notice, to: customer.email },
				{ jobId: `email-${key}` },
			),
	]);
}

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
		!before ||
		!canApplySubscriptionEvent(before.status, { type: "PAYMENT_SUCCEEDED" })
	) {
		return null;
	}
	const pending = await internalAdapter.findPendingSubscriptionInvoices(
		stripPrefix(before.id),
	);
	const unpaidSince =
		before.status === SubscriptionStatus.UNPAID
			? invoice.marked_uncollectible_at
			: null;
	if (
		pending.some(
			(other) =>
				other.status === InvoiceStatus.OPEN &&
				other.due_date === null &&
				other.amount_due > 0 &&
				(unpaidSince === null ||
					other.finalized_at === null ||
					other.finalized_at < unpaidSince),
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
	const event = await createSubscriptionUpdatedEvent(
		internalAdapter,
		before,
		after,
		`${stripPrefix(after.id)}:recovered:${stripPrefix(invoice.id)}`,
		options,
	);
	return {
		before,
		after,
		event,
		benefitWork: await recordBenefitWork(
			internalAdapter,
			event.id,
			after.id,
			"grant",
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
	if (restored.benefitWork)
		return deliverBenefitWork(context, restored.benefitWork);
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
};
