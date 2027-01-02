import { ApiError } from "@senly/errors";
import { transitionSubscription } from "@senly/machines/subscription/subscription.transition.machine";
import {
	AuditAction,
	AuditActor,
	EventsEnum,
	InvoiceStatus,
	ProrationBehavior,
	SubscriptionStatus,
	TrialMissingPaymentMethod,
} from "@senly/shared";
import type { Job } from "bullmq";

import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData, getErrorMeta } from "@/core/api/utils/event-schema";
import {
	generateEventIdempotencyKey,
	subscriptionEndedEventIdempotencyKey,
} from "@/core/api/utils/generate-event-idempotency-key";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { revokeBenefitsForScope } from "@/core/benefits/grant-service";
import { stageBenefitWork } from "@/core/benefits/recovery";
import { emitCustomerStateChanged } from "@/core/benefits/state-changed";
import { runWithTransaction } from "@/core/context";
import { now } from "@/core/context/clock";
import {
	type CustomerBalanceEffectsInput,
	runCustomerBalanceEffects,
} from "@/core/customer-balance";
import { stripPrefix } from "@/core/db/utils";
import { REMINDER_HOOK } from "@/core/invoices/collection-recovery";
import { finalizedInvoiceNumber } from "@/core/invoices/invoice-number";
import { requireInvoiceEmailDelivery } from "@/core/invoices/resend-email";
import type {
	UncollectibleInvoice,
	VoidedInvoice,
} from "@/core/invoices/void-invoice";
import {
	IN_FLIGHT_PAYMENT_INTENT_STATUSES,
	markInvoiceUncollectibleInTransaction,
	runCanceledInvoicePaymentIntentEffects,
	runVoidedInvoiceEffects,
	voidSubscriptionInvoicesInTransaction,
} from "@/core/invoices/void-invoice";
import { currencySupportsPushPrompt } from "@/core/providers/catalog";
import type { EventResponse, SubscriptionResponse } from "@/core/schemas";
import { billingSmsEnabled, enqueueBillingSms } from "@/core/sms/billing";
import {
	INCOMPLETE_SUBSCRIPTION_EXPIRY_MS,
	RENEWING_SUBSCRIPTION_STATUSES,
} from "@/core/subscriptions/billing-period";
import {
	dunningPolicyOf,
	notifySubscriptionUnpaid,
	findSentPromptTimes,
	invoicePaymentLink,
	resolveInvoiceDunningState,
	scheduleDunningFollowUps,
	settleCloseRetryReminder,
} from "@/core/subscriptions/dunning";
import {
	canApplySubscriptionEvent,
	ENTITLED_SUBSCRIPTION_STATUSES,
	DUNNING_EXHAUSTED_UNPAID_SOURCES,
	SUBSCRIPTION_EXPIRE_SOURCES,
	SUBSCRIPTION_TRIAL_END_SOURCES,
} from "@/core/subscriptions/lifecycle";
import { trialCancelsAtEnd } from "@/core/subscriptions/reminders";
import {
	recordHeldCollection,
	requeueHeldCollection,
	resumeSubscriptionInTransaction,
	startRestartedPeriod,
} from "@/core/subscriptions/resume";
import type { ResolvedDunningConfig } from "@/core/subscriptions/retry-policy";
import {
	applyDunningOverride,
	DEFAULT_DUNNING_CONFIG,
	deferPastFullPromptDay,
	dunningEndAt,
	dunningEpisodeEnd,
	dunningReminderAt,
	maxDunningAttempts,
	planNextRetry,
	snapToWindow,
} from "@/core/subscriptions/retry-policy";
import type {
	RecordedScheduleChange,
	RecordedScheduleTransition,
} from "@/core/subscriptions/schedule-events";
import {
	applyDueSubscriptionSchedule,
	cancelPendingSubscriptionSchedule,
} from "@/core/subscriptions/schedule-events";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type {
	InternalQueues,
	SubscriptionJobData,
} from "@/core/types/queues.interface";
import { getCurrentUnixTimestamp } from "@/core/utils/time";
import type { ApiVersion } from "@/core/utils/version";
import { DEFAULT_VERSION } from "@/core/utils/version";

import { delayedError, unrecoverableError } from "../bullmq";
import {
	enqueueEmail,
	enqueueInvoiceDunningCharge,
	enqueueInvoiceFinalize,
	enqueueSubscriptionIncompleteExpiry,
	requeueSubscriptionDunning,
	requeueSubscriptionResume,
	scheduleDunningReminder,
	scheduleSubscriptionRenewal,
} from "../queues/jobs";
import {
	openRenewal,
	queueRenewalReminder,
	reminderOwner,
} from "./renewal-reminders";
import {
	type FailedDunningPaymentIntent,
	MARK_UNPAID,
	failInvoiceOpenIntentsInTransaction,
	getWorkerApiEventMeta,
	auditWorkerSubscription,
	getWorkerAuditMetadata,
	requireCustomer,
	runDunningFailedIntentEffects,
	runOnRowClock,
	runWorkerPostCommitEffects,
	runWorkerResourceTransitionEffects,
} from "./shared";

const TRIAL_END = { type: "TRIAL_END" } as const;

const emitJobStateChanged = (
	internalAdapter: InternalAdapter,
	apiVersion: ApiVersion,
	job: Job<SubscriptionJobData>,
	customerId: string,
) =>
	emitCustomerStateChanged(
		{ internalAdapter, version: apiVersion, requestId: `job:${job.id}` },
		customerId,
	);

const lockSubscriptionAndEmitStateChanged = async (
	internalAdapter: InternalAdapter,
	apiVersion: ApiVersion,
	job: Job<SubscriptionJobData>,
	subscription: SubscriptionResponse,
) => {
	await internalAdapter.lockSubscription(subscription.id);
	await emitJobStateChanged(
		internalAdapter,
		apiVersion,
		job,
		subscription.customer_id,
	);
};

class LostSubscriptionUpdate extends Error {}

const recordWorkerTransition =
	(context: PaymentContext, before: SubscriptionResponse) =>
	async ({
		result,
		event,
	}: {
		result: SubscriptionResponse | null;
		event: EventResponse;
	}) => {
		if (!result) return;
		await auditWorkerSubscription(
			context.internalAdapter,
			event,
			before,
			result,
		);
		if (!ENTITLED_SUBSCRIPTION_STATUSES.has(result.status))
			await stageBenefitWork(context, event.id, result.id, "revoke");
	};

const unlessLostSubscriptionUpdate = (cause: unknown) => {
	if (cause instanceof LostSubscriptionUpdate) {
		return { result: null, event: null };
	}
	throw cause;
};

const auditWorkerSchedule = async (
	internalAdapter: InternalAdapter,
	change: RecordedScheduleChange | null,
) => {
	if (!change) return;
	await internalAdapter.createAuditLog({
		action: AuditAction.UPDATE,
		actor_type: AuditActor.SYSTEM,
		object_type: "subscription_schedule",
		object_id: change.schedule.id,
		changes: { before: change.previous, after: change.schedule },
		api_version: change.event.api_version ?? DEFAULT_VERSION,
		...getWorkerAuditMetadata(change.event.request_id),
	});
};

const runScheduleTransitionEffects = async (
	context: PaymentContext,
	options: {
		change: RecordedScheduleChange | RecordedScheduleTransition;
		customerId: string;
		subscriptionId: string;
		scope: string;
	},
) => {
	const { change } = options;
	await runWorkerPostCommitEffects(
		context,
		change.event,
		options.scope,
		async () => {
			emitEvent(context, {
				type: change.event.type,
				data: buildEventData({
					domain: "subscription_schedule",
					action: change.event.type.replace(/^subscription_schedule\./, ""),
					resource: change.schedule,
					apiEvent: getWorkerApiEventMeta(change.event),
					related: {
						subscription: { id: options.subscriptionId },
						customer: { id: options.customerId },
					},
				}),
			});
		},
	);
};

const endScheduledCancellation = async (options: {
	context: PaymentContext;
	job: Job<SubscriptionJobData>;
	internalAdapter: InternalAdapter;
	adapter: DBAdapter;
	queues: InternalQueues;
	apiVersion: ApiVersion;
	subscriptionId: string;
	subscription: SubscriptionResponse;
	scope: string;
	stillDue?: () => Promise<boolean>;
}) => {
	const { context, job, internalAdapter, subscriptionId, subscription } =
		options;
	const requestId = `job:${job.id}`;
	let balanceEffects: CustomerBalanceEffectsInput[] = [];
	let canceledSchedule: RecordedScheduleChange | null = null;

	const subscriptionCanceled = await atomicStateChange(
		options.adapter,
		internalAdapter,
		{
			requireTransaction: true,
			execute: async () => {
				await lockSubscriptionAndEmitStateChanged(
					internalAdapter,
					options.apiVersion,
					job,
					subscription,
				);
				if (options.stillDue && !(await options.stillDue())) {
					throw new LostSubscriptionUpdate();
				}
				const canceled = await internalAdapter.cancelSubscription(
					subscriptionId,
					{
						cancel_at_period_end: false,
						prorate: false,
						end_at_period_end: true,
						defer_final_invoice: true,
					},
					{ apiVersion: options.apiVersion, requestId },
				);
				if (!canceled) throw new LostSubscriptionUpdate();
				const {
					proration_credit: _prorationCredit,
					proration_refund: _prorationRefund,
					balance_effects,
					...sub
				} = canceled;
				balanceEffects = balance_effects ? [balance_effects] : [];
				canceledSchedule = await cancelPendingSubscriptionSchedule(
					internalAdapter,
					subscriptionId,
					{ apiVersion: options.apiVersion, requestId: `job:${job.id}` },
				);
				await auditWorkerSchedule(internalAdapter, canceledSchedule);
				return sub;
			},
			afterEvent: recordWorkerTransition(context, subscription),
			event: (sub) => ({
				type: EventsEnum.SUBSCRIPTION_CANCELED,
				data: { subscription: sub },
				object_type: "subscription",
				object_id: subscriptionId,
				api_version: options.apiVersion,
				request_id: requestId,
				idempotency_key: subscriptionEndedEventIdempotencyKey(
					subscriptionId,
					sub.ended_at,
				),
			}),
		},
	).catch(unlessLostSubscriptionUpdate);

	const canceledSubscription = subscriptionCanceled.result;
	if (!canceledSubscription) return false;

	await runWorkerResourceTransitionEffects({
		context,
		internalAdapter,
		change: {
			result: canceledSubscription,
			event: subscriptionCanceled.event,
		},
		scope: options.scope,
		runtimeType: "subscription.canceled",
		domain: "subscription",
		action: "canceled",
		objectType: "subscription",
		objectId: subscriptionId,
		before: subscription,
	});

	for (const effects of balanceEffects) {
		await runCustomerBalanceEffects(context, effects);
	}

	if (canceledSchedule) {
		await runScheduleTransitionEffects(context, {
			change: canceledSchedule,
			customerId: subscription.customer_id,
			subscriptionId,
			scope: "subscription_schedule.canceled.subscription_ended",
		});
	}
	if (canceledSubscription.status === "CANCELED") {
		if (subscription.cancel_at_period_end) {
			const customer = await internalAdapter.findCustomerById(
				subscription.customer_id,
			);
			if (customer?.email) {
				await enqueueEmail(
					options.queues,
					{
						type: "subscription.canceled",
						to: customer.email,
						customer_id: subscription.customer_id,
						data: { subscription_id: subscriptionId },
					},
					{
						jobId: `email-sub-canceled-${stripPrefix(subscriptionId)}-${canceledSubscription.ended_at}`,
					},
				);
			}
		}
	}
	return true;
};

export const handleSubscriptionRenewal = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	// SAFETY: the subscription worker routes jobs by `job.data.type`, so this handler only receives renewal jobs.
	const { data } = job.data as Extract<
		SubscriptionJobData,
		{ type: "renewal" }
	>;

	const subscription = await internalAdapter.findSubscriptionById(
		data.subscription_id,
	);
	if (!subscription) return;
	return runOnRowClock(internalAdapter, subscription.test_clock_id, () =>
		renewSubscription(
			context,
			job,
			internalAdapter,
			queues,
			adapter,
			apiVersion,
			subscription,
		),
	);
};

const billDeferredFinalInvoice = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	subscription: SubscriptionResponse,
) => {
	const invoiceCreated = await atomicStateChange(adapter, internalAdapter, {
		requireTransaction: true,
		execute: async () => {
			await lockSubscriptionAndEmitStateChanged(
				internalAdapter,
				apiVersion,
				job,
				subscription,
			);
			return internalAdapter.createFinalSubscriptionInvoice(subscription.id, {
				apiVersion,
				requestId: `job:${job.id}`,
			});
		},
		afterEvent: ({ event }) =>
			stageBenefitWork(context, event.id, subscription.id, "final"),
		event: (final) =>
			final?.invoice
				? {
						type: EventsEnum.INVOICE_CREATED,
						data: { invoice: final.invoice },
						object_type: "invoice",
						object_id: final.invoice.id,
						api_version: apiVersion,
						request_id: `job:${job.id}`,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.INVOICE_CREATED,
							final.invoice.id,
						),
					}
				: null,
	});
	if (!invoiceCreated.event)
		await revokeBenefitsForScope(context, {
			customerId: subscription.customer_id,
			subscriptionId: subscription.id,
			meterCredits: "only",
		});
	if (invoiceCreated.result?.balanceEffects) {
		await runCustomerBalanceEffects(
			context,
			invoiceCreated.result.balanceEffects,
		);
	}
	const invoice = invoiceCreated.result?.invoice;
	if (!invoice) return;
	await runWorkerResourceTransitionEffects({
		context,
		internalAdapter,
		change: { result: invoice, event: invoiceCreated.event },
		scope: "invoice.created.final",
		runtimeType: "invoice.created",
		domain: "invoice",
		action: "created",
		objectType: "invoice",
		objectId: invoice.id,
		auditAction: AuditAction.CREATE,
	});
	await enqueueInvoiceFinalize(queues, { invoice_id: invoice.id });
};

const billDeferredUsageInvoice = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	subscription: SubscriptionResponse,
) => {
	const invoiceCreated = await atomicStateChange(adapter, internalAdapter, {
		requireTransaction: true,
		execute: async () => {
			await lockSubscriptionAndEmitStateChanged(
				internalAdapter,
				apiVersion,
				job,
				subscription,
			);
			return internalAdapter.createDeferredUsageInvoice(subscription.id, {
				apiVersion,
				requestId: `job:${job.id}`,
			});
		},
		event: (invoice) =>
			invoice
				? {
						type: EventsEnum.INVOICE_CREATED,
						data: { invoice },
						object_type: "invoice",
						object_id: invoice.id,
						api_version: apiVersion,
						request_id: `job:${job.id}`,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.INVOICE_CREATED,
							invoice.id,
						),
					}
				: null,
	});
	const invoice = invoiceCreated.result;
	if (!invoice) return;
	await runWorkerResourceTransitionEffects({
		context,
		internalAdapter,
		change: { result: invoice, event: invoiceCreated.event },
		scope: "invoice.created.usage",
		runtimeType: "invoice.created",
		domain: "invoice",
		action: "created",
		objectType: "invoice",
		objectId: invoice.id,
		auditAction: AuditAction.CREATE,
	});
	await enqueueInvoiceFinalize(queues, { invoice_id: invoice.id });
};

const renewSubscription = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	subscription: SubscriptionResponse,
) => {
	// SAFETY: only handleSubscriptionRenewal calls this, with a renewal job.
	const { data } = job.data as Extract<
		SubscriptionJobData,
		{ type: "renewal" }
	>;

	const usageDue = await internalAdapter.findSubscriptionUsageInvoiceDue(
		data.subscription_id,
	);
	if (usageDue && usageDue.due_at <= now()) {
		await billDeferredUsageInvoice(
			context,
			job,
			internalAdapter,
			queues,
			adapter,
			apiVersion,
			subscription,
		);
	}

	if (
		subscription.status !== "CANCELED" &&
		!RENEWING_SUBSCRIPTION_STATUSES.some(
			(status) => status === subscription.status,
		)
	) {
		return;
	}
	const dueAt = await internalAdapter.findSubscriptionRenewalDueAt(
		data.subscription_id,
	);
	if (!dueAt && subscription.status === "CANCELED") {
		await revokeBenefitsForScope(context, {
			customerId: subscription.customer_id,
			subscriptionId: subscription.id,
			meterCredits: "only",
		});
		return;
	}
	if (!dueAt || dueAt > now()) return;
	if (subscription.status === "CANCELED") {
		await billDeferredFinalInvoice(
			context,
			job,
			internalAdapter,
			queues,
			adapter,
			apiVersion,
			subscription,
		);
		return;
	}
	const jobPeriodEnd = Math.floor(Date.parse(data.period_end) / 1000);
	if (subscription.current_period_end !== jobPeriodEnd) return;

	if (subscription.cancel_at_period_end) {
		const ended = await endScheduledCancellation({
			context,
			job,
			internalAdapter,
			adapter,
			queues,
			apiVersion,
			subscriptionId: data.subscription_id,
			subscription,
			scope: "subscription.canceled.renewal",
			stillDue: async () => {
				const locked = await internalAdapter.findSubscriptionById(
					data.subscription_id,
				);
				return (
					locked?.cancel_at_period_end === true &&
					locked.current_period_end === jobPeriodEnd
				);
			},
		});
		if (ended) return;
	}

	let renewedPeriodEnd: number | null = null;
	let scheduleChange: RecordedScheduleTransition | null = null;
	let itemSwap: { result: SubscriptionResponse; event: EventResponse } | null =
		null;

	const invoiceCreated = await atomicStateChange(adapter, internalAdapter, {
		requireTransaction: true,
		execute: async () => {
			const period = await internalAdapter.advanceSubscriptionPeriod(
				data.subscription_id,
				{
					expectedStatuses: RENEWING_SUBSCRIPTION_STATUSES,
					expectedPeriodEnd: jobPeriodEnd,
				},
			);
			if (!period) return null;
			renewedPeriodEnd = period.current_period_end;
			scheduleChange = await applyDueSubscriptionSchedule(
				internalAdapter,
				data.subscription_id,
				new Date(jobPeriodEnd * 1000),
				{ apiVersion, requestId: `job:${job.id}` },
			);
			await auditWorkerSchedule(internalAdapter, scheduleChange);
			if (scheduleChange && scheduleChange.outcome !== "failed") {
				const swapped = await internalAdapter.findSubscriptionById(
					data.subscription_id,
				);
				if (swapped) {
					itemSwap = {
						result: swapped,
						event: await internalAdapter.createEvent({
							type: EventsEnum.SUBSCRIPTION_UPDATED,
							data: {
								subscription: swapped,
								previous_attributes: { items: subscription.items },
							},
							object_type: "subscription",
							object_id: data.subscription_id,
							api_version: apiVersion,
							request_id: `job:${job.id}`,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.SUBSCRIPTION_UPDATED,
								`${data.subscription_id}:schedule:${jobPeriodEnd}`,
							),
						}),
					};
					await auditWorkerSubscription(
						internalAdapter,
						itemSwap.event,
						subscription,
						swapped,
					);
					await stageBenefitWork(
						context,
						itemSwap.event.id,
						swapped.id,
						"sync",
					);
				}
			}
			await emitJobStateChanged(
				internalAdapter,
				apiVersion,
				job,
				subscription.customer_id,
			);
			const usageItems = scheduleChange?.usageItems;
			return internalAdapter.createRenewalInvoice(
				data.subscription_id,
				usageItems
					? { ...period.ended_period, usageItems }
					: period.ended_period,
			);
		},
		event: (inv) =>
			inv
				? {
						type: EventsEnum.INVOICE_CREATED,
						data: { invoice: inv },
						object_type: "invoice",
						object_id: inv.id,
						api_version: apiVersion,
						request_id: `job:${job.id}`,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.INVOICE_CREATED,
							inv.id,
						),
					}
				: null,
	});

	const invoice = invoiceCreated.result;

	if (scheduleChange) {
		await runScheduleTransitionEffects(context, {
			change: scheduleChange,
			customerId: subscription.customer_id,
			subscriptionId: data.subscription_id,
			scope: "subscription_schedule.renewal",
		});
	}

	if (itemSwap) {
		await runWorkerResourceTransitionEffects({
			context,
			internalAdapter,
			change: itemSwap,
			scope: "subscription.updated.schedule",
			runtimeType: "subscription.updated",
			domain: "subscription",
			action: "updated",
			objectType: "subscription",
			objectId: data.subscription_id,
			before: subscription,
		});
	}

	if (invoice) {
		await runWorkerResourceTransitionEffects({
			context,
			internalAdapter,
			change: { result: invoice, event: invoiceCreated.event },
			scope: "invoice.created.renewal",
			runtimeType: "invoice.created",
			domain: "invoice",
			action: "created",
			objectType: "invoice",
			objectId: invoice.id,
			auditAction: AuditAction.CREATE,
		});

		await enqueueInvoiceFinalize(queues, {
			invoice_id: invoice.id,
		});
	}

	if (renewedPeriodEnd !== null) {
		await scheduleSubscriptionRenewal(
			queues,
			{
				subscription_id: data.subscription_id,
				period_end: new Date(renewedPeriodEnd * 1000).toISOString(),
			},
			new Date(renewedPeriodEnd * 1000),
		);
	}
};

export const handleSubscriptionTrialEnd = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	// SAFETY: the subscription worker routes jobs by `job.data.type`, so this handler only receives trial_end jobs.
	const { data } = job.data as Extract<
		SubscriptionJobData,
		{ type: "trial_end" }
	>;

	const subscription = await internalAdapter.findSubscriptionById(
		data.subscription_id,
	);
	if (!subscription) return;
	return runOnRowClock(internalAdapter, subscription.test_clock_id, () =>
		endSubscriptionTrial(
			context,
			job,
			internalAdapter,
			queues,
			adapter,
			apiVersion,
			subscription,
		),
	);
};

const endSubscriptionTrial = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	subscription: SubscriptionResponse,
) => {
	// SAFETY: only handleSubscriptionTrialEnd calls this, with a trial_end job.
	const { data } = job.data as Extract<
		SubscriptionJobData,
		{ type: "trial_end" }
	>;

	if (!canApplySubscriptionEvent(subscription.status, TRIAL_END)) return;
	const statusAfterTrial = transitionSubscription(
		subscription.status,
		TRIAL_END,
	);
	if (
		subscription.trial_end !== null &&
		subscription.trial_end * 1000 > now().getTime()
	) {
		return;
	}

	const cancelsWithoutPaymentMethod = async (current: SubscriptionResponse) =>
		current.status === SubscriptionStatus.TRIALING &&
		current.trial_end !== null &&
		current.trial_end * 1000 <= now().getTime() &&
		current.trial_settings.end_behavior.missing_payment_method ===
			TrialMissingPaymentMethod.CANCEL &&
		trialCancelsAtEnd(
			{ ...current, cancel_at_period_end: false },
			Boolean(
				(await requireCustomer(internalAdapter, current.customer_id))
					.default_payment_method,
			),
		);

	if (
		!subscription.cancel_at_period_end &&
		(await cancelsWithoutPaymentMethod(subscription))
	) {
		await endScheduledCancellation({
			context,
			job,
			internalAdapter,
			adapter,
			queues,
			apiVersion,
			subscriptionId: data.subscription_id,
			subscription,
			scope: "subscription.canceled.trial_missing_payment_method",
			stillDue: async () => {
				const locked = await internalAdapter.findSubscriptionById(
					data.subscription_id,
				);
				return locked !== null && (await cancelsWithoutPaymentMethod(locked));
			},
		});
		return;
	}

	if (subscription.cancel_at_period_end) {
		await endScheduledCancellation({
			context,
			job,
			internalAdapter,
			adapter,
			queues,
			apiVersion,
			subscriptionId: data.subscription_id,
			subscription,
			scope: "subscription.canceled.trial_end",
			stillDue: async () => {
				const locked = await internalAdapter.findSubscriptionById(
					data.subscription_id,
				);
				return (
					locked?.status === SubscriptionStatus.TRIALING &&
					locked.cancel_at_period_end &&
					locked.trial_end !== null &&
					locked.trial_end * 1000 <= now().getTime() &&
					locked.current_period_end === subscription.current_period_end
				);
			},
		});
		return;
	}

	let activatedSubscription: Awaited<
		ReturnType<typeof internalAdapter.findSubscriptionById>
	> = null;
	let trialPeriodEnd: number | null = null;
	let scheduleChange: RecordedScheduleTransition | null = null;

	const invoiceCreated = await atomicStateChange(adapter, internalAdapter, {
		requireTransaction: true,
		execute: async () => {
			const period = await internalAdapter.advanceSubscriptionPeriod(
				data.subscription_id,
				{
					expectedStatuses: SUBSCRIPTION_TRIAL_END_SOURCES,
					newStatus: statusAfterTrial,
					expectedPeriodEnd: subscription.current_period_end,
				},
			);
			if (!period) return null;
			trialPeriodEnd = period.current_period_end;
			scheduleChange = await applyDueSubscriptionSchedule(
				internalAdapter,
				data.subscription_id,
				new Date(subscription.current_period_end * 1000),
				{ apiVersion, requestId: `job:${job.id}` },
			);
			await auditWorkerSchedule(internalAdapter, scheduleChange);
			await emitJobStateChanged(
				internalAdapter,
				apiVersion,
				job,
				subscription.customer_id,
			);
			activatedSubscription = await internalAdapter.findSubscriptionById(
				data.subscription_id,
			);
			return internalAdapter.createRenewalInvoice(data.subscription_id, null);
		},
		event: (inv) =>
			inv
				? {
						type: EventsEnum.INVOICE_CREATED,
						data: { invoice: inv },
						object_type: "invoice",
						object_id: inv.id,
						api_version: apiVersion,
						request_id: `job:${job.id}`,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.INVOICE_CREATED,
							inv.id,
						),
					}
				: null,
		afterEvent: async ({ result }) => {
			if (!result || !activatedSubscription) return null;
			const event = await internalAdapter.createEvent({
				type: EventsEnum.SUBSCRIPTION_UPDATED,
				data: {
					subscription: activatedSubscription,
					previous_attributes:
						scheduleChange && scheduleChange.outcome !== "failed"
							? { status: "TRIALING", items: subscription.items }
							: { status: "TRIALING" },
				},
				object_type: "subscription",
				object_id: data.subscription_id,
				api_version: apiVersion,
				request_id: `job:${job.id}`,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.SUBSCRIPTION_UPDATED,
					`${data.subscription_id}:trial_end`,
				),
			});
			await auditWorkerSubscription(
				internalAdapter,
				event,
				subscription,
				activatedSubscription,
			);
			await stageBenefitWork(
				context,
				event.id,
				data.subscription_id,
				scheduleChange && scheduleChange.outcome !== "failed"
					? "sync"
					: "grant",
			);
			return event;
		},
	});

	const invoice = invoiceCreated.result;
	if (scheduleChange) {
		await runScheduleTransitionEffects(context, {
			change: scheduleChange,
			customerId: subscription.customer_id,
			subscriptionId: data.subscription_id,
			scope: "subscription_schedule.trial_end",
		});
	}
	if (!invoice) return;

	await runWorkerResourceTransitionEffects({
		context,
		internalAdapter,
		change: { result: invoice, event: invoiceCreated.event },
		scope: "invoice.created.trial_end",
		runtimeType: "invoice.created",
		domain: "invoice",
		action: "created",
		objectType: "invoice",
		objectId: invoice.id,
		auditAction: AuditAction.CREATE,
	});

	await enqueueInvoiceFinalize(queues, {
		invoice_id: invoice.id,
	});

	if (activatedSubscription) {
		await runWorkerResourceTransitionEffects({
			context,
			internalAdapter,
			change: {
				result: activatedSubscription,
				event: invoiceCreated.afterEvent ?? null,
			},
			scope: "subscription.updated.trial_end",
			runtimeType: "subscription.updated",
			domain: "subscription",
			action: "updated",
			objectType: "subscription",
			objectId: data.subscription_id,
			before: subscription,
		});
	}

	if (trialPeriodEnd !== null) {
		await scheduleSubscriptionRenewal(
			queues,
			{
				subscription_id: data.subscription_id,
				period_end: new Date(trialPeriodEnd * 1000).toISOString(),
			},
			new Date(trialPeriodEnd * 1000),
		);
	}
};

export const handleSubscriptionDunning = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	token?: string,
) => {
	// SAFETY: the subscription worker routes jobs by `job.data.type`, so this handler only receives dunning jobs.
	const { data } = job.data as Extract<
		SubscriptionJobData,
		{ type: "dunning" }
	>;

	const subscription = await internalAdapter.findSubscriptionById(
		data.subscription_id,
	);
	if (!subscription) return;
	return runOnRowClock(internalAdapter, subscription.test_clock_id, () =>
		retrySubscriptionPayment(
			context,
			job,
			internalAdapter,
			queues,
			adapter,
			apiVersion,
			subscription,
			token,
		),
	);
};

const retrySubscriptionPayment = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	subscription: SubscriptionResponse,
	token: string | undefined,
) => {
	// SAFETY: only handleSubscriptionDunning calls this, with a dunning job.
	const { data } = job.data as Extract<
		SubscriptionJobData,
		{ type: "dunning" }
	>;

	if (subscription.status !== SubscriptionStatus.PAST_DUE) return;

	const invoice = await internalAdapter.findInvoiceById(data.invoice_id);
	if (invoice?.status !== InvoiceStatus.OPEN || invoice.amount_due <= 0) return;

	const dunningState = await resolveInvoiceDunningState(
		internalAdapter,
		invoice.id,
		dunningPolicyOf(context),
	);
	const cursor = dunningState.cursor ?? invoice.attempt_count;
	const nextCheckpoint =
		dunningState.nextAt === undefined
			? invoice.next_payment_attempt
			: dunningState.nextAt;
	const attempt = cursor + 1;
	const customerInitiated = currencySupportsPushPrompt(invoice.currency);
	const maxAttempts = maxDunningAttempts(dunningState.config);
	const startedAt = now();
	if (
		!invoice.subscription_id ||
		stripPrefix(invoice.subscription_id) !== stripPrefix(subscription.id)
	)
		return;
	if (
		customerInitiated &&
		dunningState.remindedAttempt === data.attempt &&
		attempt > data.attempt
	) {
		const pending = await internalAdapter.findPendingHookDelivery(
			REMINDER_HOOK,
			reminderOwner(invoice.id, data.attempt),
		);
		if (pending)
			await queueRenewalReminder(context, internalAdapter, queues, pending);
		return;
	}
	if (
		data.max_attempts !== maxAttempts ||
		Math.min(attempt, maxAttempts + 1) !== data.attempt
	)
		return;
	if (customerInitiated) {
		requireInvoiceEmailDelivery(context, queues);
		if (
			nextCheckpoint !== null &&
			nextCheckpoint * 1000 > startedAt.getTime()
		) {
			if (token && !subscription.test_clock_id) {
				await job.moveToDelayed(nextCheckpoint * 1000, token);
				throw delayedError();
			}
			return;
		}
	}
	const episodeEnd = dunningState.startedAt
		? dunningEpisodeEnd(dunningState.startedAt, dunningState.config)
		: null;
	if (
		attempt > maxAttempts ||
		(episodeEnd !== null &&
			startedAt.getTime() >= Math.floor(episodeEnd.getTime() / 1000) * 1000)
	) {
		const { endAction } = dunningState.config;
		if (endAction === "PAST_DUE") {
			if (nextCheckpoint === null && cursor >= maxAttempts) {
				return;
			}
			const requestId = `job:${job.id}`;
			const failedIntents = await runWithTransaction(
				adapter,
				async () => {
					await internalAdapter.lockInvoiceWithOwners(data.invoice_id);
					const exhausted = await failInvoiceOpenIntentsInTransaction(
						{
							adapter,
							internalAdapter,
							paymentRegistry: context.paymentRegistry,
						},
						data.invoice_id,
						{ apiVersion, requestId },
					);
					await internalAdapter.updateInvoicePaymentAttempt(data.invoice_id, {
						attempt_count: Math.max(cursor, maxAttempts),
						next_payment_attempt: null,
					});
					return exhausted;
				},
				{ requireTransaction: true },
			);
			await runDunningFailedIntentEffects(context, failedIntents);
			return;
		}
		if (endAction === "CANCEL") {
			await cancelSubscriptionAfterDunning(
				context,
				job,
				internalAdapter,
				adapter,
				apiVersion,
				subscription,
			);
			return;
		}
		const requestId = `job:${job.id}`;
		const unpaidStatus = transitionSubscription(
			subscription.status,
			MARK_UNPAID,
		);
		const uncollectible: UncollectibleInvoice[] = [];
		const failedIntents: FailedDunningPaymentIntent[] = [];
		const subscriptionUpdated = await atomicStateChange(
			adapter,
			internalAdapter,
			{
				requireTransaction: true,
				execute: async () => {
					const unpaid = await internalAdapter.updateSubscriptionStatus(
						data.subscription_id,
						{
							status: unpaidStatus,
						},
						DUNNING_EXHAUSTED_UNPAID_SOURCES,
					);
					if (unpaid) {
						await emitJobStateChanged(
							internalAdapter,
							apiVersion,
							job,
							unpaid.customer_id,
						);
						await internalAdapter.lockInvoiceWithOwners(data.invoice_id);
						const exhausted = await failInvoiceOpenIntentsInTransaction(
							{
								adapter,
								internalAdapter,
								paymentRegistry: context.paymentRegistry,
							},
							data.invoice_id,
							{ apiVersion, requestId },
						);
						failedIntents.push(...exhausted);
						const marked = await markInvoiceUncollectibleInTransaction(
							internalAdapter,
							data.invoice_id,
							{
								apiVersion,
								requestId,
								audit: {
									actor_type: AuditActor.SYSTEM,
									...getWorkerAuditMetadata(requestId),
								},
							},
						);
						if (marked) uncollectible.push(marked);
					}
					return unpaid;
				},
				afterEvent: recordWorkerTransition(context, subscription),
				event: (sub) =>
					sub
						? {
								type: EventsEnum.SUBSCRIPTION_UPDATED,
								data: {
									subscription: sub,
									previous_attributes: { status: "PAST_DUE" },
								},
								object_type: "subscription",
								object_id: data.subscription_id,
								api_version: apiVersion,
								request_id: requestId,
								idempotency_key: generateEventIdempotencyKey(
									EventsEnum.SUBSCRIPTION_UPDATED,
									`${data.subscription_id}:unpaid`,
								),
							}
						: null,
			},
		);

		const unpaidSubscription = subscriptionUpdated.result;
		if (!unpaidSubscription) return;

		await runWorkerResourceTransitionEffects({
			context,
			internalAdapter,
			change: { result: unpaidSubscription, event: subscriptionUpdated.event },
			scope: "subscription.updated.dunning",
			runtimeType: "subscription.updated",
			domain: "subscription",
			action: "updated",
			objectType: "subscription",
			objectId: data.subscription_id,
			before: subscription,
		});

		await runDunningFailedIntentEffects(context, failedIntents);
		await runDunningUncollectibleEffects(context, uncollectible);

		await notifySubscriptionUnpaid(
			context,
			internalAdapter,
			queues,
			invoice,
			data.subscription_id,
			maxAttempts,
			dunningState.config.emails.unpaid,
		);
		return;
	}

	const awaitingFirstPayment =
		customerInitiated &&
		dunningState.startedAt !== null &&
		!dunningState.lastFailureCode;
	const retryAt = planNextRetry({
		code: null,
		attempt: awaitingFirstPayment ? attempt + 1 : attempt,
		failedAt: startedAt,
		firstFailureAt: dunningState.startedAt ?? startedAt,
		zone: dunningState.zone,
		invoiceId: stripPrefix(invoice.id),
		config: dunningState.config,
	});
	const finalReminder =
		customerInitiated &&
		(attempt >= maxAttempts ||
			(awaitingFirstPayment && attempt + 1 >= maxAttempts));
	const nextAt = finalReminder ? null : retryAt.nextAttemptAt;
	const fallbackAttemptAt = Math.floor(
		(nextAt ?? dunningEndAt(retryAt.episodeEnd, startedAt)).getTime() / 1000,
	);

	if (customerInitiated && invoice.payment_intent_id) {
		const intent = await internalAdapter.findPaymentIntentById(
			invoice.payment_intent_id,
		);
		if (intent && IN_FLIGHT_PAYMENT_INTENT_STATUSES.includes(intent.status)) {
			await internalAdapter.updateInvoicePaymentAttempt(data.invoice_id, {
				attempt_count: cursor,
				next_payment_attempt: fallbackAttemptAt,
			});
			return;
		}
	}

	if (
		customerInitiated &&
		nextCheckpoint &&
		nextCheckpoint * 1000 <= startedAt.getTime()
	) {
		await sendDunningReminder(
			context,
			job,
			internalAdapter,
			queues,
			adapter,
			apiVersion,
			subscription,
			true,
		);
	}
	if (!invoice.auto_advance || customerInitiated) {
		const spent = await internalAdapter.updateInvoicePaymentAttempt(
			data.invoice_id,
			{
				attempt_count: nextAt ? attempt : maxAttempts,
				next_payment_attempt: fallbackAttemptAt,
			},
		);
		await settleCloseRetryReminder(internalAdapter, spent, dunningState.config);
		await scheduleDunningFollowUps(
			context,
			queues,
			data.subscription_id,
			spent,
		);
		return;
	}

	const promptWindow = {
		zone: dunningState.zone,
		invoiceId: stripPrefix(invoice.id),
		config: dunningState.config,
	};
	const windowAt = deferPastFullPromptDay(
		snapToWindow(startedAt, promptWindow),
		{
			...promptWindow,
			sentPrompts: await findSentPromptTimes(
				internalAdapter,
				stripPrefix(invoice.id),
			),
		},
	);
	if (windowAt.getTime() > startedAt.getTime()) {
		const lastChance =
			episodeEnd !== null && windowAt.getTime() >= episodeEnd.getTime();
		const deferred = await internalAdapter.updateInvoicePaymentAttempt(
			data.invoice_id,
			{
				attempt_count: lastChance ? Math.max(cursor, maxAttempts) : cursor,
				next_payment_attempt: Math.floor(
					(lastChance && episodeEnd ? episodeEnd : windowAt).getTime() / 1000,
				),
			},
		);
		if (lastChance) {
			await scheduleDunningFollowUps(
				context,
				queues,
				data.subscription_id,
				deferred,
			);
			return;
		}
		if (subscription.test_clock_id) return;
		await job.moveToDelayed(windowAt.getTime(), token);
		throw delayedError();
	}

	await internalAdapter.updateInvoicePaymentAttempt(data.invoice_id, {
		attempt_count: cursor,
		next_payment_attempt: fallbackAttemptAt,
	});

	await enqueueInvoiceDunningCharge(
		queues,
		{
			invoice_id: data.invoice_id,
			payment_intent_id: invoice.payment_intent_id ?? undefined,
			dunning_attempt: attempt,
		},
		data.attempt,
	);
};

const runDunningUncollectibleEffects = async (
	context: PaymentContext,
	uncollectible: UncollectibleInvoice[],
) => {
	for (const marked of uncollectible) {
		await runWorkerPostCommitEffects(
			context,
			marked.event,
			"invoice.marked_uncollectible.dunning",
			async () => {
				emitEvent(context, {
					type: "invoice.marked_uncollectible",
					data: buildEventData({
						domain: "invoice",
						action: "marked_uncollectible",
						resource: marked.invoice,
						apiEvent: getWorkerApiEventMeta(marked.event),
						details: { previousStatus: marked.previousStatus },
					}),
				});
			},
		);
		await runCanceledInvoicePaymentIntentEffects(
			context,
			marked.paymentIntents,
			"invoice_marked_uncollectible",
		);
	}
};

const cancelSubscriptionAfterDunning = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	subscription: SubscriptionResponse,
) => {
	// SAFETY: only retrySubscriptionPayment calls this, with a dunning job.
	const { data } = job.data as Extract<
		SubscriptionJobData,
		{ type: "dunning" }
	>;
	const requestId = `job:${job.id}`;
	const uncollectible: UncollectibleInvoice[] = [];
	const failedIntents: FailedDunningPaymentIntent[] = [];
	let balanceEffects: CustomerBalanceEffectsInput[] = [];
	let canceledSchedule: RecordedScheduleChange | null = null;

	const subscriptionCanceled = await atomicStateChange(
		adapter,
		internalAdapter,
		{
			requireTransaction: true,
			execute: async () => {
				await lockSubscriptionAndEmitStateChanged(
					internalAdapter,
					apiVersion,
					job,
					subscription,
				);
				const locked = await internalAdapter.findSubscriptionById(
					data.subscription_id,
				);
				if (locked?.status !== SubscriptionStatus.PAST_DUE) {
					throw new LostSubscriptionUpdate();
				}
				const canceled = await internalAdapter.cancelSubscription(
					data.subscription_id,
					{ cancel_at_period_end: false, prorate: false },
					{ apiVersion, requestId },
				);
				if (!canceled) throw new LostSubscriptionUpdate();
				const {
					proration_credit: _prorationCredit,
					proration_refund: _prorationRefund,
					balance_effects,
					...sub
				} = canceled;
				balanceEffects = balance_effects ? [balance_effects] : [];
				canceledSchedule = await cancelPendingSubscriptionSchedule(
					internalAdapter,
					data.subscription_id,
					{ apiVersion, requestId },
				);
				await auditWorkerSchedule(internalAdapter, canceledSchedule);
				await internalAdapter.lockInvoiceWithOwners(data.invoice_id);
				const exhausted = await failInvoiceOpenIntentsInTransaction(
					{
						adapter,
						internalAdapter,
						paymentRegistry: context.paymentRegistry,
					},
					data.invoice_id,
					{ apiVersion, requestId },
				);
				failedIntents.push(...exhausted);
				const marked = await markInvoiceUncollectibleInTransaction(
					internalAdapter,
					data.invoice_id,
					{
						apiVersion,
						requestId,
						audit: {
							actor_type: AuditActor.SYSTEM,
							...getWorkerAuditMetadata(requestId),
						},
					},
				);
				if (marked) uncollectible.push(marked);
				return sub;
			},
			afterEvent: recordWorkerTransition(context, subscription),
			event: (sub) => ({
				type: EventsEnum.SUBSCRIPTION_CANCELED,
				data: { subscription: sub },
				object_type: "subscription",
				object_id: data.subscription_id,
				api_version: apiVersion,
				request_id: requestId,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.SUBSCRIPTION_CANCELED,
					data.subscription_id,
				),
			}),
		},
	).catch(unlessLostSubscriptionUpdate);

	const canceledSubscription = subscriptionCanceled.result;
	if (!canceledSubscription) return;

	await runWorkerResourceTransitionEffects({
		context,
		internalAdapter,
		change: {
			result: canceledSubscription,
			event: subscriptionCanceled.event,
		},
		scope: "subscription.canceled.dunning",
		runtimeType: "subscription.canceled",
		domain: "subscription",
		action: "canceled",
		objectType: "subscription",
		objectId: data.subscription_id,
		before: subscription,
	});

	for (const effects of balanceEffects) {
		await runCustomerBalanceEffects(context, effects);
	}

	if (canceledSchedule) {
		await runScheduleTransitionEffects(context, {
			change: canceledSchedule,
			customerId: subscription.customer_id,
			subscriptionId: data.subscription_id,
			scope: "subscription_schedule.canceled.subscription_ended",
		});
	}

	await runDunningFailedIntentEffects(context, failedIntents);
	await runDunningUncollectibleEffects(context, uncollectible);
};

export const enqueueDueSubscriptionDunning = async (
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	limit: number,
	config: ResolvedDunningConfig = DEFAULT_DUNNING_CONFIG,
) => {
	const candidates = await internalAdapter.findSubscriptionsDueForDunning(
		limit,
		config,
	);
	const nowMs = now().getTime();
	for (const candidate of candidates) {
		const maxAttempts = maxDunningAttempts(
			applyDunningOverride(config, candidate.dunning),
		);
		await requeueSubscriptionDunning(
			queues,
			{
				subscription_id: candidate.subscription_id,
				invoice_id: candidate.invoice_id,
				attempt: Math.min(candidate.attempt_count + 1, maxAttempts + 1),
				max_attempts: maxAttempts,
			},
			Math.max(0, (candidate.next_payment_attempt?.getTime() ?? nowMs) - nowMs),
		);
	}
	const reminders = await internalAdapter.findInvoicesDueForDunningReminder(
		config,
		limit,
	);
	for (const reminder of reminders) {
		await scheduleDunningReminder(
			queues,
			{
				subscription_id: reminder.subscription_id,
				invoice_id: reminder.invoice_id,
				attempt: reminder.attempt,
			},
			reminder.remind_at,
		);
	}
	return { due: candidates.length, enqueued: candidates.length };
};

export const handleSubscriptionDunningReminder = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	token?: string,
) => {
	// SAFETY: the subscription worker routes jobs by `job.data.type`, so this handler only receives dunning_reminder jobs.
	const { data } = job.data as Extract<
		SubscriptionJobData,
		{ type: "dunning_reminder" }
	>;

	const subscription = await internalAdapter.findSubscriptionById(
		data.subscription_id,
	);
	if (!subscription) return;
	return runOnRowClock(internalAdapter, subscription.test_clock_id, () =>
		sendDunningReminder(
			context,
			job,
			internalAdapter,
			queues,
			adapter,
			apiVersion,
			subscription,
			false,
			token,
		),
	);
};

const sendDunningReminder = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	subscription: SubscriptionResponse,
	atCheckpoint = false,
	token?: string,
) => {
	// SAFETY: both dunning job types carry the invoice and reminder number.
	const { data } = job.data as Extract<
		SubscriptionJobData,
		{ type: "dunning_reminder" | "dunning" }
	>;

	if (subscription.status !== SubscriptionStatus.PAST_DUE) return;

	const invoice = await internalAdapter.findInvoiceById(data.invoice_id);
	if (
		invoice?.status !== InvoiceStatus.OPEN ||
		!invoice.subscription_id ||
		stripPrefix(invoice.subscription_id) !== stripPrefix(subscription.id)
	)
		return;
	const dunningState = await resolveInvoiceDunningState(
		internalAdapter,
		invoice.id,
		dunningPolicyOf(context),
	);
	const { config } = dunningState;
	const nextPaymentAttempt =
		dunningState.nextAt === undefined
			? invoice.next_payment_attempt
			: dunningState.nextAt;
	const maxAttempts = maxDunningAttempts(config);
	if (
		(dunningState.cursor ?? invoice.attempt_count) + 1 !== data.attempt ||
		data.attempt > maxAttempts ||
		nextPaymentAttempt === null ||
		(!atCheckpoint && nextPaymentAttempt * 1000 <= now().getTime())
	) {
		return;
	}
	if (
		dunningState.startedAt &&
		nextPaymentAttempt >=
			Math.floor(
				dunningEpisodeEnd(dunningState.startedAt, config).getTime() / 1000,
			)
	) {
		return;
	}
	let reminderAt = nextPaymentAttempt;
	if (currencySupportsPushPrompt(invoice.currency)) {
		requireInvoiceEmailDelivery(context, queues);
		const at = now();
		if (!atCheckpoint) {
			const due = dunningReminderAt({
				at: new Date(nextPaymentAttempt * 1000),
				startedAt: dunningState.startedAt,
				lastFailureCode: dunningState.lastFailureCode,
				zone: dunningState.zone,
				config,
				invoiceId: invoice.id,
				currency: invoice.currency,
			});
			if (!due) return;
			reminderAt = Math.floor(due.getTime() / 1000);
			if (due > at) {
				if (token && !invoice.test_clock_id) {
					await job.moveToDelayed(due.getTime(), token);
					throw delayedError();
				}
				return;
			}
		}
		if (
			snapToWindow(at, {
				zone: dunningState.zone,
				invoiceId: stripPrefix(invoice.id),
				config,
			}) > at
		)
			return;
	}

	const finalAttempt =
		data.attempt === maxAttempts ||
		(!dunningState.lastFailureCode && data.attempt + 1 === maxAttempts);
	const mobile = currencySupportsPushPrompt(invoice.currency);
	const eventType = mobile
		? EventsEnum.INVOICE_PAYMENT_REMINDER
		: EventsEnum.INVOICE_PAYMENT_RETRY_UPCOMING;
	const previousReminders = mobile
		? (
				await internalAdapter.listEvents(maxAttempts, undefined, undefined, {
					type: EventsEnum.INVOICE_PAYMENT_REMINDER,
					object_type: "invoice",
					object_id: stripPrefix(invoice.id),
				})
			).data
		: [];
	const reminderDetails = {
		reminder_number: previousReminders.length + 1,
		final_reminder: finalAttempt,
	};
	const retryDetails = {
		attempt: data.attempt,
		max_attempts: maxAttempts,
		next_payment_attempt: nextPaymentAttempt,
		final_attempt: finalAttempt,
	};
	const requestId = `job:${job.id}`;
	const claimed = await atomicStateChange(adapter, internalAdapter, {
		requireTransaction: true,
		execute: async () => {
			if (mobile) {
				await internalAdapter.lockInvoiceWithOwners(stripPrefix(invoice.id));
				if (!(await openRenewal(internalAdapter, invoice.id))) return null;
				const live = await internalAdapter.findInvoiceDunningState(
					stripPrefix(invoice.id),
				);
				if (
					live?.attempt_count !== data.attempt - 1 ||
					live.dunning_reminded_attempt === data.attempt
				)
					return null;
			}
			return internalAdapter.claimInvoiceDunningReminder(
				stripPrefix(invoice.id),
				data.attempt,
			);
		},
		afterEvent: async ({ event }) => {
			if (!mobile || !config.emails.retryUpcoming) return;
			const [receipt] = await internalAdapter.createPluginHookDeliveries(
				event.id,
				[
					{
						hook: REMINDER_HOOK,
						plugin_id: reminderOwner(invoice.id, data.attempt),
					},
				],
			);
			if (!receipt) throw new Error("Missing renewal reminder receipt");
			return receipt;
		},
		event: (claimedInvoice) =>
			claimedInvoice
				? {
						...(mobile
							? {
									type: EventsEnum.INVOICE_PAYMENT_REMINDER as const,
									data: { invoice: claimedInvoice, ...reminderDetails },
								}
							: {
									type: EventsEnum.INVOICE_PAYMENT_RETRY_UPCOMING as const,
									data: { invoice: claimedInvoice, ...retryDetails },
								}),
						object_type: "invoice",
						object_id: stripPrefix(invoice.id),
						api_version: apiVersion,
						request_id: requestId,
						idempotency_key: generateEventIdempotencyKey(
							eventType,
							`${stripPrefix(invoice.id)}:${data.attempt}`,
						),
					}
				: null,
	});
	const reminded = claimed.result ?? invoice;
	if (claimed.result) {
		await runWorkerPostCommitEffects(
			context,
			claimed.event,
			eventType,
			async () => {
				emitEvent(context, {
					type: eventType,
					data: buildEventData({
						domain: "invoice",
						action: mobile ? "payment_reminder" : "payment_retry_upcoming",
						outcome: "info",
						resource: reminded,
						apiEvent: getWorkerApiEventMeta(claimed.event),
						details: mobile ? reminderDetails : retryDetails,
					}),
				});
			},
		);
	}
	const email = !mobile && config.emails.retryUpcoming;
	const sms = billingSmsEnabled(context, "invoicePaymentRetryUpcoming");
	if (claimed.result && (sms || email)) {
		const customer = await internalAdapter.findCustomerById(
			reminded.customer_id,
		);
		if (
			customer &&
			((sms && customer.phone_number) || (email && customer.email))
		) {
			const { zone } = dunningState;
			const notice = {
				type: "invoice.payment_retry_upcoming" as const,
				customer_id: reminded.customer_id,
				data: {
					invoice_id: reminded.id,
					invoice_number: finalizedInvoiceNumber(reminded),
					amount_due: reminded.amount_due,
					currency: reminded.currency,
					payment_link: await invoicePaymentLink(context, reminded.id),
					attempt: data.attempt,
					max_attempts: maxAttempts,
					next_attempt_at: nextPaymentAttempt,
					time_zone: zone,
					final_attempt: finalAttempt,
					auto_charge:
						reminded.auto_advance &&
						!currencySupportsPushPrompt(reminded.currency),
				},
			};
			const key = `retry-upcoming-${stripPrefix(reminded.id)}-${data.attempt}`;
			await Promise.all([
				sms &&
					enqueueBillingSms(
						context,
						notice,
						mobile ? `renewal-${stripPrefix(reminded.id)}-${reminderAt}` : key,
						customer,
					),
				email &&
					customer.email &&
					enqueueEmail(
						queues,
						{ ...notice, to: customer.email },
						{ jobId: `email-${key}` },
					),
			]);
		}
	}
	if (mobile && config.emails.retryUpcoming) {
		const receipt =
			claimed.afterEvent ??
			(await internalAdapter.findPendingHookDelivery(
				REMINDER_HOOK,
				reminderOwner(invoice.id, data.attempt),
			));
		if (receipt)
			await queueRenewalReminder(context, internalAdapter, queues, receipt);
	}
};

export const handleSubscriptionCancel = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	// SAFETY: the subscription worker routes jobs by `job.data.type`, so this handler only receives cancel jobs.
	const { data } = job.data as Extract<SubscriptionJobData, { type: "cancel" }>;

	const subscription = await internalAdapter.findSubscriptionById(
		data.subscription_id,
	);
	if (!subscription) return;
	return runOnRowClock(internalAdapter, subscription.test_clock_id, () =>
		cancelSubscriptionJob(
			context,
			job,
			internalAdapter,
			queues,
			adapter,
			apiVersion,
			subscription,
		),
	);
};

const cancelSubscriptionJob = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	subscription: SubscriptionResponse,
) => {
	// SAFETY: only handleSubscriptionCancel calls this, with a cancel job.
	const { data } = job.data as Extract<SubscriptionJobData, { type: "cancel" }>;

	if (subscription.status === "CANCELED") return;

	const requestId = `job:${job.id}`;
	let voidedInvoices: VoidedInvoice[] = [];
	let balanceEffects: CustomerBalanceEffectsInput[] = [];
	let canceledSchedule: RecordedScheduleChange | null = null;
	const subscriptionCanceled = await atomicStateChange(
		adapter,
		internalAdapter,
		{
			requireTransaction:
				subscription.status === SubscriptionStatus.INCOMPLETE ||
				(!data.cancel_at_period_end &&
					subscription.status !== SubscriptionStatus.TRIALING),
			execute: async () => {
				await lockSubscriptionAndEmitStateChanged(
					internalAdapter,
					apiVersion,
					job,
					subscription,
				);
				const canceled = await internalAdapter.cancelSubscription(
					data.subscription_id,
					{ cancel_at_period_end: data.cancel_at_period_end, prorate: false },
					{ apiVersion, requestId },
				);
				if (!canceled) throw new LostSubscriptionUpdate();
				const {
					proration_credit: _prorationCredit,
					proration_refund: _prorationRefund,
					balance_effects,
					...sub
				} = canceled;
				balanceEffects = balance_effects ? [balance_effects] : [];
				if (subscription.status === SubscriptionStatus.INCOMPLETE) {
					voidedInvoices = await voidSubscriptionInvoicesInTransaction(
						internalAdapter,
						data.subscription_id,
						{
							apiVersion,
							requestId,
							audit: {
								actor_type: AuditActor.SYSTEM,
								...getWorkerAuditMetadata(requestId),
							},
						},
					);
				}
				if (sub.status === SubscriptionStatus.CANCELED) {
					canceledSchedule = await cancelPendingSubscriptionSchedule(
						internalAdapter,
						data.subscription_id,
						{ apiVersion, requestId },
					);
					await auditWorkerSchedule(internalAdapter, canceledSchedule);
				}
				return sub;
			},
			afterEvent: recordWorkerTransition(context, subscription),
			event: (sub) =>
				sub.status === SubscriptionStatus.CANCELED
					? {
							type: EventsEnum.SUBSCRIPTION_CANCELED,
							data: { subscription: sub },
							object_type: "subscription",
							object_id: data.subscription_id,
							api_version: apiVersion,
							request_id: requestId,
							idempotency_key: subscriptionEndedEventIdempotencyKey(
								data.subscription_id,
								sub.ended_at,
							),
						}
					: {
							type: EventsEnum.SUBSCRIPTION_UPDATED,
							data: {
								subscription: sub,
								previous_attributes: {
									cancel_at_period_end: subscription.cancel_at_period_end,
									canceled_at: subscription.canceled_at,
									cancel_at: subscription.cancel_at,
								},
							},
							object_type: "subscription",
							object_id: data.subscription_id,
							api_version: apiVersion,
							request_id: requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.SUBSCRIPTION_UPDATED,
								data.subscription_id,
							),
						},
		},
	).catch(unlessLostSubscriptionUpdate);

	const canceledSubscription = subscriptionCanceled.result;
	if (!canceledSubscription) {
		const current = await internalAdapter.findSubscriptionById(
			data.subscription_id,
		);
		if (!current || current.status === SubscriptionStatus.CANCELED) return;

		const refusal = new ApiError(
			`Subscription '${data.subscription_id}' is '${current.status}' and cannot be canceled ${data.cancel_at_period_end ? "at period end" : "now"}`,
			"INVALID_STATUS_TRANSITION",
			409,
			{ status: current.status },
		);
		emitEvent(context, {
			type: "subscription.cancel_failed",
			data: buildEventData({
				domain: "subscription",
				action: "cancel_failed",
				outcome: "failed",
				resource: { id: data.subscription_id },
				details: {
					status: current.status,
					cancelAtPeriodEnd: data.cancel_at_period_end,
					reason: data.reason,
				},
				error: getErrorMeta(refusal),
			}),
		});
		throw unrecoverableError(refusal.message);
	}

	await runWorkerResourceTransitionEffects({
		context,
		internalAdapter,
		change: { result: canceledSubscription, event: subscriptionCanceled.event },
		scope: "subscription.canceled",
		runtimeType:
			canceledSubscription.status === SubscriptionStatus.CANCELED
				? "subscription.canceled"
				: "subscription.updated",
		domain: "subscription",
		action:
			canceledSubscription.status === SubscriptionStatus.CANCELED
				? "canceled"
				: "updated",
		objectType: "subscription",
		objectId: data.subscription_id,
		before: subscription,
	});

	if (canceledSchedule) {
		await runScheduleTransitionEffects(context, {
			change: canceledSchedule,
			customerId: subscription.customer_id,
			subscriptionId: data.subscription_id,
			scope: "subscription_schedule.canceled.subscription_ended",
		});
	}

	for (const voided of voidedInvoices) {
		await runVoidedInvoiceEffects(context, voided);
	}

	for (const effects of balanceEffects) {
		await runCustomerBalanceEffects(context, effects);
	}

	const customer = await requireCustomer(
		internalAdapter,
		subscription.customer_id,
	);

	await enqueueEmail(
		queues,
		canceledSubscription.status === SubscriptionStatus.CANCELED
			? {
					type: "subscription.canceled",
					to: customer.email,
					customer_id: subscription.customer_id,
					data: {
						subscription_id: data.subscription_id,
						reason: data.reason,
					},
				}
			: {
					type: "subscription.cancel_scheduled",
					to: customer.email,
					customer_id: subscription.customer_id,
					data: {
						subscription_id: data.subscription_id,
						cancel_at:
							canceledSubscription.cancel_at ??
							canceledSubscription.current_period_end,
						time_zone: canceledSubscription.billing_time_zone,
						reason: data.reason,
					},
				},
	);
};

export const enqueueDueIncompleteExpiries = async (
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	limit: number,
) => {
	const due = await internalAdapter.findIncompleteSubscriptionsToExpire(
		new Date(now().getTime() - INCOMPLETE_SUBSCRIPTION_EXPIRY_MS),
		limit,
	);
	for (const subscriptionId of due) {
		await enqueueSubscriptionIncompleteExpiry(queues, {
			subscription_id: subscriptionId,
		});
	}
	return { due: due.length, enqueued: due.length };
};

export const handleSubscriptionIncompleteExpiry = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	// SAFETY: the subscription worker routes jobs by `job.data.type`, so this handler only receives incomplete_expiry jobs.
	const { data } = job.data as Extract<
		SubscriptionJobData,
		{ type: "incomplete_expiry" }
	>;
	const subscription = await internalAdapter.findSubscriptionById(
		data.subscription_id,
	);
	if (!subscription) return;
	return runOnRowClock(internalAdapter, subscription.test_clock_id, () =>
		expireIncompleteSubscription(
			context,
			job,
			internalAdapter,
			adapter,
			apiVersion,
			subscription,
		),
	);
};

const expireIncompleteSubscription = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	subscription: SubscriptionResponse,
) => {
	if (subscription.status !== SubscriptionStatus.INCOMPLETE) return "skipped";
	if (
		now().getTime() <
		subscription.current_period_start * 1000 + INCOMPLETE_SUBSCRIPTION_EXPIRY_MS
	) {
		return "skipped";
	}
	const expiredStatus = transitionSubscription(subscription.status, {
		type: "EXPIRE",
	});

	const subscriptionId = stripPrefix(subscription.id);
	const requestId = `job:${job.id}`;
	let voidedInvoices: VoidedInvoice[] = [];
	const expired = await atomicStateChange(adapter, internalAdapter, {
		requireTransaction: true,
		execute: async () => {
			await internalAdapter.lockSubscription(subscriptionId);
			const after = await internalAdapter.updateSubscriptionStatus(
				subscriptionId,
				{
					status: expiredStatus,
					ended_at: getCurrentUnixTimestamp(),
				},
				SUBSCRIPTION_EXPIRE_SOURCES,
			);
			if (!after) return null;
			await emitJobStateChanged(
				internalAdapter,
				apiVersion,
				job,
				after.customer_id,
			);
			voidedInvoices = await voidSubscriptionInvoicesInTransaction(
				internalAdapter,
				subscriptionId,
				{
					apiVersion,
					requestId,
					audit: {
						actor_type: AuditActor.SYSTEM,
						...getWorkerAuditMetadata(requestId),
					},
				},
			);
			return after;
		},
		afterEvent: recordWorkerTransition(context, subscription),
		event: (after) =>
			after
				? {
						type: EventsEnum.SUBSCRIPTION_UPDATED,
						data: {
							subscription: after,
							previous_attributes: { status: SubscriptionStatus.INCOMPLETE },
						},
						object_type: "subscription",
						object_id: subscriptionId,
						api_version: apiVersion,
						request_id: requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.SUBSCRIPTION_UPDATED,
							`${subscriptionId}:incomplete_expired`,
						),
					}
				: null,
	}).catch((cause: unknown) => {
		if (
			cause instanceof ApiError &&
			cause.errorCode === "PAYMENT_IN_PROGRESS"
		) {
			return null;
		}
		throw cause;
	});
	if (!expired) return "deferred";
	const expiredSubscription = expired.result;
	if (!expiredSubscription) return "skipped";

	await runWorkerResourceTransitionEffects({
		context,
		internalAdapter,
		change: { result: expiredSubscription, event: expired.event },
		scope: "subscription.updated.incomplete_expired",
		runtimeType: "subscription.updated",
		domain: "subscription",
		action: "updated",
		objectType: "subscription",
		objectId: subscriptionId,
		before: subscription,
	});
	for (const voided of voidedInvoices) {
		await runVoidedInvoiceEffects(context, voided);
	}

	return "expired";
};

export const handleSubscriptionPause = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	// SAFETY: the subscription worker routes jobs by `job.data.type`, so this handler only receives pause jobs.
	const { data } = job.data as Extract<SubscriptionJobData, { type: "pause" }>;

	const subscription = await internalAdapter.findSubscriptionById(
		data.subscription_id,
	);
	if (!subscription) return;
	if (!canApplySubscriptionEvent(subscription.status, { type: "PAUSE" })) {
		return;
	}

	const subscriptionPaused = await atomicStateChange(adapter, internalAdapter, {
		execute: async () => {
			const paused = await internalAdapter.pauseSubscription(
				data.subscription_id,
			);
			if (paused) {
				await emitJobStateChanged(
					internalAdapter,
					apiVersion,
					job,
					paused.customer_id,
				);
			}
			return paused;
		},
		afterEvent: recordWorkerTransition(context, subscription),
		event: (sub) =>
			sub
				? {
						type: EventsEnum.SUBSCRIPTION_PAUSED,
						data: { subscription: sub },
						object_type: "subscription",
						object_id: data.subscription_id,
						api_version: apiVersion,
						request_id: `job:${job.id}`,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.SUBSCRIPTION_PAUSED,
							data.subscription_id,
						),
					}
				: null,
	});

	const pausedSubscription = subscriptionPaused.result;
	if (!pausedSubscription) return;

	await runWorkerResourceTransitionEffects({
		context,
		internalAdapter,
		change: { result: pausedSubscription, event: subscriptionPaused.event },
		scope: "subscription.paused",
		runtimeType: "subscription.paused",
		domain: "subscription",
		action: "paused",
		objectType: "subscription",
		objectId: data.subscription_id,
		before: subscription,
	});
};

export const enqueueDueSubscriptionResumes = async (
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	limit: number,
) => {
	const due = await internalAdapter.findPausedSubscriptionsToResume(now());
	const batch = due.slice(0, limit);
	for (const subscription of batch) {
		await requeueSubscriptionResume(
			queues,
			{ subscription_id: subscription.id },
			subscription.resumes_at,
		);
	}
	return { due: due.length, enqueued: batch.length };
};

export const handleSubscriptionResume = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	// SAFETY: the subscription worker routes jobs by `job.data.type`, so this handler only receives resume jobs.
	const { data } = job.data as Extract<SubscriptionJobData, { type: "resume" }>;

	const subscription = await internalAdapter.findSubscriptionById(
		data.subscription_id,
	);
	if (!subscription) return;
	return runOnRowClock(internalAdapter, subscription.test_clock_id, () =>
		resumePausedSubscription(
			context,
			job,
			internalAdapter,
			queues,
			adapter,
			apiVersion,
			subscription,
		),
	);
};

const resumePausedSubscription = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	subscription: SubscriptionResponse,
) => {
	// SAFETY: only handleSubscriptionResume calls this, with a resume job.
	const { data } = job.data as Extract<SubscriptionJobData, { type: "resume" }>;

	if (subscription.status !== "PAUSED") return;
	if (
		subscription.resumes_at === null ||
		subscription.resumes_at > getCurrentUnixTimestamp()
	) {
		return;
	}

	const subscriptionResumed = await atomicStateChange(
		adapter,
		internalAdapter,
		{
			requireTransaction:
				subscription.current_period_end <= getCurrentUnixTimestamp() &&
				!subscription.cancel_at_period_end,
			execute: async () => {
				await lockSubscriptionAndEmitStateChanged(
					internalAdapter,
					apiVersion,
					job,
					subscription,
				);
				const outcome = await resumeSubscriptionInTransaction(
					internalAdapter,
					data.subscription_id,
					ProrationBehavior.NONE,
					{
						apiVersion,
						requestId: `job:${job.id}`,
						audit: {
							actor_type: AuditActor.SYSTEM,
							...getWorkerAuditMetadata(`job:${job.id}`),
						},
					},
				);
				if (!outcome) throw new LostSubscriptionUpdate();
				return outcome;
			},
			afterEvent: async ({ event, result }) => {
				await auditWorkerSubscription(
					internalAdapter,
					event,
					subscription,
					result.subscription,
				);
				if (result.itemSwap)
					await auditWorkerSubscription(
						internalAdapter,
						result.itemSwap.event,
						subscription,
						result.itemSwap.result,
					);
				await auditWorkerSchedule(internalAdapter, result.scheduleChange);
				await stageBenefitWork(context, event.id, data.subscription_id, "sync");
				return recordHeldCollection(
					internalAdapter,
					data.subscription_id,
					event.id,
				);
			},
			event: (resumed) => ({
				type: EventsEnum.SUBSCRIPTION_RESUMED,
				data: { subscription: resumed.subscription },
				object_type: "subscription",
				object_id: data.subscription_id,
				api_version: apiVersion,
				request_id: `job:${job.id}`,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.SUBSCRIPTION_RESUMED,
					data.subscription_id,
				),
			}),
		},
	).catch(unlessLostSubscriptionUpdate);

	const resumed = subscriptionResumed.result;
	if (!resumed) return;

	if (resumed.scheduleChange) {
		await runScheduleTransitionEffects(context, {
			change: resumed.scheduleChange,
			customerId: subscription.customer_id,
			subscriptionId: data.subscription_id,
			scope: "subscription_schedule.resume",
		});
	}
	if (resumed.itemSwap) {
		await runWorkerResourceTransitionEffects({
			context,
			internalAdapter,
			change: resumed.itemSwap,
			scope: "subscription.updated.schedule.resume",
			runtimeType: "subscription.updated",
			domain: "subscription",
			action: "updated",
			objectType: "subscription",
			objectId: data.subscription_id,
			before: subscription,
		});
	}

	await runWorkerResourceTransitionEffects({
		context,
		internalAdapter,
		change: { result: resumed.subscription, event: subscriptionResumed.event },
		scope: "subscription.resumed",
		runtimeType: "subscription.resumed",
		domain: "subscription",
		action: "resumed",
		objectType: "subscription",
		objectId: data.subscription_id,
		before: subscription,
	});

	await startRestartedPeriod(context, queues, resumed);
	if ("afterEvent" in subscriptionResumed && subscriptionResumed.afterEvent) {
		await requeueHeldCollection(
			internalAdapter,
			queues,
			subscriptionResumed.afterEvent,
		);
	}
};
