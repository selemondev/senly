import {
	ApiError,
	paymentErrorFor,
	type PaymentErrorSource,
} from "@senly/errors";
import {
	paymentIntentLifecycle,
	transitionPaymentIntent,
} from "@senly/machines/payment_intent/payment_intent.transition.machine";
import { transitionSubscription } from "@senly/machines/subscription/subscription.transition.machine";
import {
	AuditAction,
	AuditActor,
	EventsEnum,
	formatMoney,
	InvoiceStatus,
	money,
	PaymentIntentStatus,
	SubscriptionStatus,
} from "@senly/shared";
import type { Job } from "bullmq";

import { enqueueWebhookDeliveriesForEvent } from "@/core/api/utils/dispatch-webhooks";
import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { stageBenefitWork } from "@/core/benefits/recovery";
import { emitCustomerStateChanged } from "@/core/benefits/state-changed";
import { isCheckoutCollectingInvoice } from "@/core/checkout/subscription-checkout";
import { runWithTransaction } from "@/core/context";
import { now, realClock } from "@/core/context/clock";
import {
	type InvoiceFinalizationBalance,
	runCustomerBalanceEffects,
} from "@/core/customer-balance";
import { stripPrefix } from "@/core/db/utils";
import {
	canRecoverFirstCharge,
	heldChargeKey,
} from "@/core/invoices/collection-recovery";
import { enqueueInvoiceFinalizedEmail } from "@/core/invoices/finalized-email";
import { finalizedInvoiceNumber } from "@/core/invoices/invoice-number";
import { requireInvoiceEmailDelivery } from "@/core/invoices/resend-email";
import {
	applySucceededPaymentToInvoice,
	runInvoicePaymentEffects,
} from "@/core/invoices/settle-invoice";
import type {
	CanceledInvoicePaymentIntent,
	InvoicePaymentCancellationReason,
} from "@/core/invoices/void-invoice";
import {
	IN_FLIGHT_PAYMENT_INTENT_STATUSES,
	cancelUnsentPaymentIntentInTransaction,
	runCanceledInvoicePaymentIntentEffects,
} from "@/core/invoices/void-invoice";
import {
	closeLiveAttempts,
	hasPromptSendClaim,
	isUnsentPaymentIntent,
	type PreparedAttemptData,
} from "@/core/payments/attempts/attempt-rounds";
import {
	confirmAccount,
	prepareConfirmRoute,
} from "@/core/payments/attempts/resolve-confirm";
import { enqueueAttemptSend } from "@/core/payments/attempts/send-attempt";
import {
	dunningScanLeadDays,
	planDunningAction,
} from "@/core/payments/dunning-cadence";
import {
	defaultAmountStep,
	isOnAmountStep,
	refuseUnchargeableAmount,
} from "@/core/payments/money-scale";
import { paymentErrorFromCause } from "@/core/payments/payment-error";
import type {
	PaymentRoute,
	PaymentSelection,
} from "@/core/payments/payment-method-router";
import { routeErrorSource } from "@/core/payments/provider-errors";
import type { ProviderRegistry } from "@/core/payments/provider-registry";
import {
	currencySupportsPushPrompt,
	catalogProviderOrUndefined,
} from "@/core/providers/catalog";
import type {
	CustomerResponse,
	InvoiceResponse,
	PaymentIntentResponse,
} from "@/core/schemas";
import { billingSmsEnabled, enqueueBillingSms } from "@/core/sms/billing";
import type { SubscriptionStatusChange } from "@/core/subscriptions/dunning";
import {
	dunningPolicyOf,
	notifySubscriptionUnpaid,
	findSentPromptTimes,
	markSubscriptionPastDue,
	recordInvoiceAutoChargeRefusal,
	recordInvoicePaymentFailure,
	recordUnstartedInvoiceChargeFailure,
	resolveInvoiceDunningState,
	restoreSubscriptionAfterPayment,
	runInvoicePaymentFailureEffects,
	runSubscriptionRestoredEffects,
	runSubscriptionStatusChangeEffects,
	scheduleDunningFollowUps,
} from "@/core/subscriptions/dunning";
import {
	canApplySubscriptionEvent,
	SUBSCRIPTION_MARK_UNPAID_SOURCES,
} from "@/core/subscriptions/lifecycle";
import {
	deferPastFullPromptDay,
	dunningEndAt,
	dunningEpisodeEnd,
	MAX_DUNNING_REMINDER_OFFSET_DAYS,
	maxDunningAttempts,
	planNextRetry,
	snapToWindow,
} from "@/core/subscriptions/retry-policy";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type {
	InternalQueues,
	InvoiceAutoChargeJobData,
	InvoiceJobData,
} from "@/core/types/queues.interface";
import { buildInvoiceEmailPaymentUrl } from "@/core/utils/checkout-links";
import type { ApiVersion } from "@/core/utils/version";

import { delayedError, unrecoverableError } from "../bullmq";
import { enqueueEmail, enqueueInvoiceAutoCharge } from "../queues/jobs";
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

const OPEN_INVOICE_PAYMENT_INTENT_STATUSES = [
	PaymentIntentStatus.REQUIRES_CONFIRMATION,
	PaymentIntentStatus.REQUIRES_ACTION,
	PaymentIntentStatus.PROCESSING,
];
const INITIATION_UNSENT_SOURCES = paymentIntentLifecycle.sources({
	type: "INITIATION_UNSENT",
});

const amountStepFor = (
	registry: ProviderRegistry | undefined,
	currency: string | undefined,
): number =>
	currency
		? (registry?.router().amountRules(currency).step ??
			defaultAmountStep(currency))
		: 100;

const recoverWorkerPaymentIntentInitiationFailure = async (
	adapter: DBAdapter,
	internalAdapter: InternalAdapter,
	paymentIntentId: string,
	errorSource: PaymentErrorSource,
) => {
	await runWithTransaction(
		adapter,
		async () => {
			await internalAdapter.lockPaymentIntent(paymentIntentId);
			const live = await internalAdapter.findPaymentIntentById(paymentIntentId);
			if (!live || (await hasPromptSendClaim(internalAdapter, live.id))) return;
			const paymentError = paymentErrorFor(
				"payment_initiation_failed",
				realClock.now(),
				errorSource,
			);
			const requeued = await internalAdapter.updatePaymentIntentStatusIfCurrent(
				paymentIntentId,
				INITIATION_UNSENT_SOURCES,
				{
					status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
				},
			);
			if (requeued) {
				await closeLiveAttempts(
					{ adapter, internalAdapter },
					paymentIntentId,
					"FAIL",
					{ last_error: paymentError },
				);
			}
		},
		{ requireTransaction: true },
	);
};

const resolveAutoChargeMethod = async (
	internalAdapter: InternalAdapter,
	invoice: InvoiceResponse,
	customer: CustomerResponse,
) => {
	const ownMethodId = invoice.subscription_id
		? ((await internalAdapter.findSubscriptionById(invoice.subscription_id))
				?.payment_method_id ?? null)
		: invoice.payment_method_id;
	if (ownMethodId) {
		const own = await internalAdapter.findPaymentMethodPayer(ownMethodId);
		if (own && own.customer_id === customer.id) {
			return own;
		}
	}
	if (customer.default_payment_method) {
		const fallback = await internalAdapter.findPaymentMethodPayer(
			customer.default_payment_method,
		);
		if (fallback && fallback.customer_id === customer.id) {
			return fallback;
		}
	}
	return null;
};

const resolveAutoChargeRoute = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	invoice: InvoiceResponse,
	customer: CustomerResponse,
): Promise<
	{ kind: "no_payment_method" } | { kind: "routed"; route: PaymentRoute }
> => {
	const method = await resolveAutoChargeMethod(
		internalAdapter,
		invoice,
		customer,
	);
	if (!method || !method.payer || !method.payer.value) {
		return { kind: "no_payment_method" };
	}
	if (!context.paymentRegistry.has(method.provider, invoice.test_clock_id)) {
		const refusal = context.paymentRegistry.refusal(
			method.provider,
			"operator",
		);
		throw Object.assign(unrecoverableError(refusal.message), {
			cause: refusal,
			errorCode: refusal.errorCode,
		});
	}
	const providerAdapter = context.paymentRegistry.adapter(
		method.provider,
		invoice.test_clock_id,
	);
	const match = providerAdapter
		.describe()
		.networks.filter(
			(candidate) =>
				candidate.flow === "PUSH_PROMPT" &&
				candidate.payer.type === method.payer?.type,
		)
		.flatMap((candidate) => {
			const asset = candidate.assets.find(
				(item) => item.unit === invoice.currency,
			);
			return asset ? [{ network: candidate, asset }] : [];
		})[0];
	if (!match) {
		return { kind: "no_payment_method" };
	}
	const selection: PaymentSelection = {
		type: match.network.methodType,
		network: match.network.id,
		asset: match.asset.id,
		payer: method.payer.value,
		channel: "checkout",
	};
	const route = context.paymentRegistry.router().route(selection, {
		currency: invoice.currency,
		testClock: Boolean(invoice.test_clock_id),
	});
	refuseUnchargeableAmount(invoice.amount_due, route.asset);
	return { kind: "routed", route };
};

const prepareAutoChargeAttempt = (
	route: PaymentRoute,
	intent: Pick<PaymentIntentResponse, "id" | "amount" | "currency">,
): PreparedAttemptData => {
	const prepared = prepareConfirmRoute(route, intent);
	return {
		provider: route.provider,
		network: route.network.id,
		flow: route.flow,
		asset_id: route.asset.id,
		asset_symbol: route.asset.symbol,
		asset_decimals: route.asset.decimals,
		asset_unit: route.asset.unit,
		asset_amount: prepared?.amount ?? BigInt(intent.amount),
		account: confirmAccount(route, prepared),
		payer_type:
			route.payer !== null &&
			(route.network.payer.type === "phone" ||
				route.network.payer.type === "address")
				? route.network.payer.type
				: null,
		payer_identifier: route.payer,
		next_action: prepared?.nextAction ?? null,
	};
};

const isCollectionSuspended = async (
	internalAdapter: InternalAdapter,
	subscriptionId: string | null,
) => {
	if (!subscriptionId) return false;
	const subscription =
		await internalAdapter.findSubscriptionById(subscriptionId);
	return subscription?.status === SubscriptionStatus.PAUSED;
};

const isAutoChargeWithheld = async (
	internalAdapter: InternalAdapter,
	subscriptionId: string | null,
) => {
	if (!subscriptionId) return false;
	const subscription =
		await internalAdapter.findSubscriptionById(subscriptionId);
	return (
		subscription?.status === SubscriptionStatus.PAUSED ||
		subscription?.status === SubscriptionStatus.UNPAID
	);
};

export const handleInvoiceFinalize = async (
	context: PaymentContext,
	job: Job<InvoiceJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	// SAFETY: the invoice worker routes jobs by `job.data.type`, so this handler only receives finalize jobs.
	const { data } = job.data as Extract<InvoiceJobData, { type: "finalize" }>;

	const invoice = await internalAdapter.findInvoiceById(data.invoice_id);
	if (!invoice) {
		throw new Error(`Invoice ${data.invoice_id} not found`);
	}
	return runOnRowClock(internalAdapter, invoice.test_clock_id, () =>
		finalizeDraftInvoice(
			context,
			job,
			internalAdapter,
			queues,
			adapter,
			apiVersion,
			invoice,
		),
	);
};

const startRenewalReminders = async (
	context: PaymentContext,
	queues: InternalQueues,
	store: InternalAdapter,
	invoice: InvoiceResponse,
	writer: { apiVersion: ApiVersion; requestId: string },
) => {
	if (
		!invoice.subscription_id ||
		invoice.status !== InvoiceStatus.OPEN ||
		!invoice.auto_advance ||
		invoice.amount_due <= 0 ||
		invoice.due_date !== null ||
		!currencySupportsPushPrompt(invoice.currency)
	)
		return null;
	const subscription = await store.findSubscriptionById(
		invoice.subscription_id,
	);
	if (
		!subscription ||
		(subscription.status !== SubscriptionStatus.ACTIVE &&
			subscription.status !== SubscriptionStatus.PAST_DUE)
	)
		return null;
	requireInvoiceEmailDelivery(context, queues);
	if (!invoice.customer_email)
		throw new ApiError(
			"The renewal invoice needs a customer email address",
			"SERVICE_UNAVAILABLE",
			503,
		);
	const change =
		subscription.status === SubscriptionStatus.ACTIVE
			? await markSubscriptionPastDue(
					store,
					subscription,
					subscription.status,
					invoice,
					writer,
				)
			: null;
	if (!change && subscription.status !== SubscriptionStatus.PAST_DUE)
		return null;
	const invoiceId = stripPrefix(invoice.id);
	const { zone, config, cursor } = await resolveInvoiceDunningState(
		store,
		invoice.id,
		dunningPolicyOf(context),
	);
	const startedAt = now();
	await store.startInvoiceDunning(invoiceId, startedAt);
	const plan = planNextRetry({
		code: null,
		attempt: 1,
		failedAt: startedAt,
		firstFailureAt: startedAt,
		zone,
		invoiceId,
		config,
	});
	const next =
		maxDunningAttempts(config) === 1
			? plan.episodeEnd
			: (plan.nextAttemptAt ?? plan.episodeEnd);
	const scheduled = await store.updateInvoicePaymentAttempt(invoiceId, {
		attempt_count: cursor ?? 0,
		next_payment_attempt: Math.floor(next.getTime() / 1000),
	});
	return { change, scheduled };
};

const finalizeDraftInvoice = async (
	context: PaymentContext,
	job: Job<InvoiceJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	invoice: InvoiceResponse,
) => {
	// SAFETY: only handleInvoiceFinalize calls this, with a finalize job.
	const { data } = job.data as Extract<InvoiceJobData, { type: "finalize" }>;

	if (invoice.status !== "DRAFT") {
		if (
			invoice.status === InvoiceStatus.OPEN &&
			invoice.auto_advance &&
			invoice.due_date === null &&
			!invoice.payment_intent_id
		) {
			if (currencySupportsPushPrompt(invoice.currency)) {
				await enqueueInvoiceFinalizedEmail(
					context,
					internalAdapter,
					queues,
					invoice,
				);
				return;
			}
			await enqueueInvoiceAutoCharge(queues, { invoice_id: data.invoice_id });
		}
		return;
	}
	if (invoice.subscription_id && !invoice.auto_advance) return;
	if (await isCollectionSuspended(internalAdapter, invoice.subscription_id)) {
		return;
	}

	let balanceEvents: InvoiceFinalizationBalance["events"] = [];
	let restored: SubscriptionStatusChange | null = null;
	let pastDue: SubscriptionStatusChange | null = null;
	let remindersStarted = false;
	const invoiceFinalized = await atomicStateChange(adapter, internalAdapter, {
		requireTransaction: true,
		execute: async () => {
			const balance: InvoiceFinalizationBalance = {
				apiVersion,
				requestId: `job:${job.id}`,
				events: [],
			};
			const finalized = await internalAdapter.finalizeInvoice(
				data.invoice_id,
				undefined,
				{ requireAutoAdvance: invoice.subscription_id !== null, balance },
			);
			balanceEvents = balance.events;
			if (finalized) {
				const reminders = await startRenewalReminders(
					context,
					queues,
					internalAdapter,
					finalized,
					{ apiVersion, requestId: `job:${job.id}` },
				);
				if (reminders) {
					remindersStarted = true;
					pastDue = reminders.change;
					return reminders.scheduled;
				}
			}
			restored =
				finalized && balance.events.length > 0
					? await restoreSubscriptionAfterPayment(internalAdapter, finalized, {
							apiVersion,
							requestId: `job:${job.id}`,
						})
					: null;
			return finalized;
		},
		event: (inv) =>
			inv
				? {
						type: EventsEnum.INVOICE_FINALIZED,
						data: { invoice: inv },
						object_type: "invoice",
						object_id: data.invoice_id,
						api_version: apiVersion,
						request_id: `job:${job.id}`,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.INVOICE_FINALIZED,
							data.invoice_id,
						),
					}
				: null,
		afterEvent: async ({ result: inv }) =>
			inv?.status === InvoiceStatus.PAID
				? internalAdapter.createEvent({
						type: EventsEnum.INVOICE_PAID,
						data: { invoice: inv },
						object_type: "invoice",
						object_id: data.invoice_id,
						api_version: apiVersion,
						request_id: `job:${job.id}`,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.INVOICE_PAID,
							data.invoice_id,
						),
					})
				: null,
	});

	const result = invoiceFinalized.result;
	if (!result) return;

	await runWorkerResourceTransitionEffects({
		context,
		internalAdapter,
		change: { result, event: invoiceFinalized.event },
		scope: "invoice.finalized",
		runtimeType: "invoice.finalized",
		domain: "invoice",
		action: "finalized",
		objectType: "invoice",
		objectId: data.invoice_id,
		before: invoice,
	});

	if (invoiceFinalized.afterEvent) {
		await runWorkerPostCommitEffects(
			context,
			invoiceFinalized.afterEvent,
			"invoice.paid",
		);
	}
	await runCustomerBalanceEffects(context, { events: balanceEvents });
	await runSubscriptionRestoredEffects(context, restored);
	if (pastDue) {
		await runSubscriptionStatusChangeEffects(
			context,
			pastDue,
			"subscription.updated.past_due",
		);
	}
	if (
		result.subscription_id &&
		(remindersStarted || result.next_payment_attempt !== null)
	) {
		await scheduleDunningFollowUps(
			context,
			queues,
			result.subscription_id,
			result,
		);
	}

	if (
		result.auto_advance &&
		result.due_date === null &&
		!currencySupportsPushPrompt(result.currency)
	) {
		await enqueueInvoiceAutoCharge(queues, {
			invoice_id: data.invoice_id,
		});
	}

	await enqueueInvoiceFinalizedEmail(context, internalAdapter, queues, result);
};

export const handleInvoiceAutoCharge = async (
	context: PaymentContext,
	job: Job<InvoiceJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	token?: string,
) => {
	// SAFETY: the invoice worker routes jobs by `job.data.type`, so this handler only receives auto_charge jobs.
	const { data } = job.data as Extract<InvoiceJobData, { type: "auto_charge" }>;

	const invoice = await internalAdapter.findInvoiceById(data.invoice_id);
	if (!invoice) {
		throw new Error(`Invoice ${data.invoice_id} not found`);
	}
	return runOnRowClock(internalAdapter, invoice.test_clock_id, () =>
		autoChargeInvoice(
			context,
			job,
			internalAdapter,
			queues,
			adapter,
			invoice,
			token,
		),
	);
};

const recoveryStillApplies = async (
	store: InternalAdapter,
	invoice: InvoiceResponse,
	data: InvoiceAutoChargeJobData,
) => {
	if (data.held_charge_key) {
		if (
			!invoice.subscription_id ||
			(await store.findSubscriptionById(invoice.subscription_id))?.status !==
				SubscriptionStatus.ACTIVE
		)
			return false;
		if (data.held_charge_key !== (await heldChargeKey(store, invoice)))
			return false;
	}
	return (
		!data.recovery_event_id ||
		canRecoverFirstCharge(store, invoice, data.recovery_event_id)
	);
};

const autoChargeInvoice = async (
	context: PaymentContext,
	job: Job<InvoiceJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	invoice: InvoiceResponse,
	token: string | undefined,
) => {
	// SAFETY: only handleInvoiceAutoCharge calls this, with an auto_charge job.
	const { data } = job.data as Extract<InvoiceJobData, { type: "auto_charge" }>;

	if (invoice.status !== "OPEN" || !invoice.auto_advance) return;
	if (!(await recoveryStillApplies(internalAdapter, invoice, data))) return;
	if (invoice.amount_due <= 0) return;
	if (await isAutoChargeWithheld(internalAdapter, invoice.subscription_id)) {
		return;
	}
	if (
		await isCheckoutCollectingInvoice(internalAdapter, invoice.subscription_id)
	) {
		return;
	}
	if (
		(data.recovery_event_id ||
			data.held_charge_key ||
			data.dunning_attempt !== undefined ||
			data.payment_method_changed) &&
		currencySupportsPushPrompt(invoice.currency)
	) {
		await enqueueInvoiceFinalizedEmail(
			context,
			internalAdapter,
			queues,
			invoice,
		);
		return;
	}
	const refusedForAmount = async (cause: unknown): Promise<boolean> => {
		if (
			!(cause instanceof ApiError) ||
			(cause.errorCode !== "PAYMENT_AMOUNT_EXCEEDS_LIMIT" &&
				cause.errorCode !== "INVALID_AMOUNT")
		) {
			return false;
		}
		const code =
			cause.errorCode === "INVALID_AMOUNT" ? "invalid_amount" : cause.errorCode;
		context.logger.warn(
			"Auto-charge refused: the payment method cannot charge this amount",
			{
				code,
				invoice_id: invoice.id,
				amount_due: invoice.amount_due,
			},
		);
		const refusal = await runWithTransaction(
			adapter,
			() =>
				recordInvoiceAutoChargeRefusal(internalAdapter, invoice.id, {
					apiVersion: context.version,
					requestId: `job:${job.id}`,
					error: { code, message: cause.message },
					dunning: dunningPolicyOf(context),
				}),
			{ requireTransaction: true },
		);
		await runInvoicePaymentFailureEffects(context, refusal);
		return true;
	};

	const invoiceAmountStep = amountStepFor(
		context.paymentRegistry,
		invoice.currency,
	);
	if (!isOnAmountStep(invoice.amount_due, invoiceAmountStep)) {
		context.logger.warn(
			"Auto-charge refused: invoice amount is not on the currency step",
			{
				code: "invalid_amount",
				invoice_id: invoice.id,
				amount_due: invoice.amount_due,
			},
		);
		const refusal = await runWithTransaction(
			adapter,
			() =>
				recordInvoiceAutoChargeRefusal(internalAdapter, invoice.id, {
					apiVersion: context.version,
					requestId: `job:${job.id}`,
					error: {
						code: "invalid_amount",
						message: `Amount ${invoice.amount_due} is ${formatMoney(money(invoice.amount_due, invoice.currency))}, but payments in ${invoice.currency} take a multiple of ${invoiceAmountStep} minor units`,
					},
					dunning: dunningPolicyOf(context),
				}),
			{ requireTransaction: true },
		);
		await runInvoicePaymentFailureEffects(context, refusal);
		return;
	}

	const paymentIntentId = data.payment_intent_id ?? invoice.payment_intent_id;
	let paymentIntent = paymentIntentId
		? await internalAdapter.findPaymentIntentById(paymentIntentId)
		: null;

	if (paymentIntentId && !paymentIntent) {
		throw new Error(`Payment intent ${paymentIntentId} not found`);
	}

	if (paymentIntent?.status === PaymentIntentStatus.SUCCEEDED) {
		const succeededPaymentIntent = paymentIntent;
		const invoicePayment = await runWithTransaction(
			adapter,
			() =>
				applySucceededPaymentToInvoice(
					internalAdapter,
					succeededPaymentIntent,
					{
						apiVersion: context.version,
						requestId: `job:${job.id}`,
						refundUnapplied: false,
						paymentRegistry: context.paymentRegistry,
					},
				),
			{ requireTransaction: true },
		);
		if (invoicePayment) {
			await runInvoicePaymentEffects(context, invoicePayment, "default");
			return;
		}
	}

	if (
		data.dunning_attempt !== undefined &&
		invoice.subscription_id &&
		(!paymentIntent ||
			!IN_FLIGHT_PAYMENT_INTENT_STATUSES.includes(paymentIntent.status))
	) {
		const at = now();
		const state = await resolveInvoiceDunningState(
			internalAdapter,
			invoice.id,
			dunningPolicyOf(context),
		);
		const promptWindow = {
			zone: state.zone,
			invoiceId: stripPrefix(invoice.id),
			config: state.config,
		};
		const windowAt = invoice.test_clock_id
			? at
			: deferPastFullPromptDay(snapToWindow(at, promptWindow), {
					...promptWindow,
					sentPrompts: await findSentPromptTimes(
						internalAdapter,
						stripPrefix(invoice.id),
					),
				});
		const episodeEnd = state.startedAt
			? dunningEpisodeEnd(state.startedAt, state.config)
			: null;
		if (episodeEnd !== null && windowAt.getTime() >= episodeEnd.getTime()) {
			const spent = await internalAdapter.updateInvoicePaymentAttempt(
				stripPrefix(invoice.id),
				{
					attempt_count: Math.max(
						invoice.attempt_count,
						maxDunningAttempts(state.config),
					),
					next_payment_attempt: Math.floor(
						dunningEndAt(episodeEnd, at).getTime() / 1000,
					),
				},
			);
			await scheduleDunningFollowUps(
				context,
				queues,
				invoice.subscription_id,
				spent,
			);
			return;
		}
		if (windowAt.getTime() > at.getTime()) {
			await job.moveToDelayed(windowAt.getTime(), token);
			throw delayedError();
		}
	}
	if (
		paymentIntent &&
		IN_FLIGHT_PAYMENT_INTENT_STATUSES.includes(paymentIntent.status)
	) {
		return;
	}

	const customer = await requireCustomer(internalAdapter, invoice.customer_id);
	const routed = await resolveAutoChargeRoute(
		context,
		internalAdapter,
		invoice,
		customer,
	).catch(async (cause: unknown) => {
		if (await refusedForAmount(cause)) return null;
		throw cause;
	});
	if (routed === null) return;
	if (routed.kind === "no_payment_method") {
		context.logger.warn("Auto-charge refused: no payment method to charge", {
			code: "NO_PAYMENT_METHOD",
			invoice_id: invoice.id,
			customer_id: invoice.customer_id,
		});
		const refusal = await runWithTransaction(
			adapter,
			() =>
				recordInvoiceAutoChargeRefusal(internalAdapter, invoice.id, {
					apiVersion: context.version,
					requestId: `job:${job.id}`,
					error: {
						code: "NO_PAYMENT_METHOD",
						message: `Customer ${invoice.customer_id} has no payment method to charge for invoice ${invoice.id}`,
					},
					dunning: dunningPolicyOf(context),
				}),
			{ requireTransaction: true },
		);
		await runInvoicePaymentFailureEffects(context, refusal);
		return;
	}
	const paymentRoute = routed.route;
	if (paymentRoute.flow === "PUSH_PROMPT") {
		const current = await internalAdapter.findInvoiceById(invoice.id);
		if (
			current?.status !== InvoiceStatus.OPEN ||
			!current.auto_advance ||
			current.amount_due <= 0
		)
			return;
		await enqueueInvoiceFinalizedEmail(
			context,
			internalAdapter,
			queues,
			current,
		);
		return;
	}
	const catalogProvider = catalogProviderOrUndefined(
		paymentRoute.provider,
		context.paymentRegistry.catalog,
	);

	const shouldCreatePaymentIntent =
		!paymentIntent ||
		[
			PaymentIntentStatus.SUCCEEDED,
			PaymentIntentStatus.FAILED,
			PaymentIntentStatus.CANCELED,
		].includes(paymentIntent.status);

	if (shouldCreatePaymentIntent) {
		const requestId = `job:${job.id}`;
		const linked = await atomicStateChange(adapter, internalAdapter, {
			requireTransaction: true,
			execute: async () => {
				await internalAdapter.lockInvoiceWithOwners(invoice.id);
				const current = await internalAdapter.findInvoiceById(invoice.id);
				if (current?.status !== InvoiceStatus.OPEN || current.amount_due <= 0) {
					return null;
				}
				if (!(await recoveryStillApplies(internalAdapter, current, data)))
					return null;
				const open = (
					await internalAdapter.findPaymentIntentsByInvoice(invoice.id)
				).filter((intent) =>
					OPEN_INVOICE_PAYMENT_INTENT_STATUSES.includes(intent.status),
				);
				const superseded: CanceledInvoicePaymentIntent[] = [];
				let adopted: (typeof open)[number] | undefined;
				for (const intent of open) {
					if (!(await isUnsentPaymentIntent(internalAdapter, intent))) {
						adopted = intent;
						break;
					}
				}
				if (!adopted) {
					for (const intent of open) {
						if (!adopted && intent.amount === current.amount_due) {
							adopted = intent;
							continue;
						}
						const canceled = await cancelUnsentPaymentIntentInTransaction(
							{ adapter, internalAdapter },
							intent,
							{
								apiVersion: context.version,
								requestId,
								audit: {
									actor_type: AuditActor.SYSTEM,
									...getWorkerAuditMetadata(requestId),
								},
							},
							"payment_superseded",
						);
						if (!canceled) {
							throw new Error(
								`Payment intent ${intent.id} changed while invoice ${invoice.id} was auto-charged`,
							);
						}
						superseded.push(canceled);
					}
				}
				const target =
					adopted ??
					(await internalAdapter.createPaymentIntent({
						amount: current.amount_due,
						currency: current.currency,
						phone_number: paymentRoute.payer ?? undefined,
						customer_id: invoice.customer_id,
						provider: catalogProvider,
						invoice_id: data.invoice_id,
						subscription_id: invoice.subscription_id ?? undefined,
						description: `Payment for invoice ${invoice.number}`,
					}));
				const linkedInvoice = await internalAdapter.updateInvoice(
					data.invoice_id,
					{ payment_intent_id: target.id },
				);
				return {
					paymentIntent: target,
					created: !adopted,
					linkedInvoice,
					superseded,
				};
			},
			event: (result) =>
				result?.created
					? {
							type: EventsEnum.PAYMENT_INTENT_CREATED,
							data: { payment_intent: result.paymentIntent },
							object_type: "payment_intent",
							object_id: result.paymentIntent.id,
							api_version: context.version,
							request_id: requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.PAYMENT_INTENT_CREATED,
								result.paymentIntent.id,
							),
						}
					: null,
		});
		if (!linked.result) return;
		await runCanceledInvoicePaymentIntentEffects(
			context,
			linked.result.superseded,
			"payment_superseded",
		);
		const createdPaymentIntent = linked.result.paymentIntent;
		const linkedInvoice = linked.result.linkedInvoice;
		const paymentIntentCreated = linked.event;

		if (paymentIntentCreated) {
			await runWorkerPostCommitEffects(
				context,
				paymentIntentCreated,
				"payment_intent.created.auto_charge",
				async () => {
					emitEvent(context, {
						type: "payment_intent.created",
						data: buildEventData({
							domain: "payment_intent",
							action: "created",
							resource: createdPaymentIntent,
							apiEvent: getWorkerApiEventMeta(paymentIntentCreated),
						}),
					});

					await internalAdapter.createAuditLog({
						action: AuditAction.CREATE,
						actor_type: AuditActor.SYSTEM,
						object_type: "payment_intent",
						object_id: createdPaymentIntent.id,
						changes: { after: createdPaymentIntent },
						api_version: context.version,
						...getWorkerAuditMetadata(paymentIntentCreated.request_id),
					});
				},
			);
		}

		await runWorkerPostCommitEffects(
			context,
			null,
			"invoice.payment_initiated.auto_charge",
			async () => {
				emitEvent(context, {
					type: "invoice.payment_initiated",
					data: buildEventData({
						domain: "invoice",
						action: "payment_initiated",
						resource: linkedInvoice,
						details: {
							previousStatus: invoice.status,
							payment_intent_id: createdPaymentIntent.id,
						},
					}),
				});

				await internalAdapter.createAuditLog({
					action: AuditAction.UPDATE,
					actor_type: AuditActor.SYSTEM,
					object_type: "invoice",
					object_id: invoice.id,
					changes: {
						before: invoice,
						after: linkedInvoice,
					},
					api_version: context.version,
					...getWorkerAuditMetadata(`job:${job.id}`),
				});
			},
		);

		if (!(await isUnsentPaymentIntent(internalAdapter, createdPaymentIntent))) {
			return;
		}
		paymentIntent = createdPaymentIntent;
	}

	if (!paymentIntent) {
		return;
	}

	if (paymentIntent.status === PaymentIntentStatus.SUCCEEDED) {
		return;
	}

	if (IN_FLIGHT_PAYMENT_INTENT_STATUSES.includes(paymentIntent.status)) {
		return;
	}

	transitionPaymentIntent(paymentIntent.status, {
		type: "CONFIRM",
	});
	const preparedAttempt = prepareAutoChargeAttempt(paymentRoute, paymentIntent);

	const confirmRequestId = `job:${job.id}`;
	let stoppedPaymentIntent: CanceledInvoicePaymentIntent | null = null;
	let stopReason: InvoicePaymentCancellationReason =
		"invoice_collection_stopped";
	const paymentIntentConfirmed = await atomicStateChange(
		adapter,
		internalAdapter,
		{
			execute: async () => {
				const confirmed = await internalAdapter.confirmPaymentIntent(
					paymentIntent.id,
					undefined,
					{
						require_auto_advance: true,
						dunning_attempt: data.payment_method_changed
							? undefined
							: (data.dunning_attempt ?? 1),
						prepared: preparedAttempt,
					},
				);
				if (!confirmed && shouldCreatePaymentIntent) {
					const current = await internalAdapter.findInvoiceById(
						data.invoice_id,
					);
					stopReason =
						current &&
						(current.status === InvoiceStatus.OPEN ||
							current.status === InvoiceStatus.UNCOLLECTIBLE) &&
						paymentIntent.amount > current.amount_due
							? "invoice_amount_reduced"
							: "invoice_collection_stopped";
					stoppedPaymentIntent = await cancelUnsentPaymentIntentInTransaction(
						{ adapter, internalAdapter },
						paymentIntent,
						{
							apiVersion: context.version,
							requestId: confirmRequestId,
							audit: {
								actor_type: AuditActor.SYSTEM,
								...getWorkerAuditMetadata(confirmRequestId),
							},
						},
						stopReason,
					);
				}
				const dunningAttempt = data.dunning_attempt;
				if (confirmed && dunningAttempt !== undefined) {
					const current = await internalAdapter.findInvoiceById(
						data.invoice_id,
					);
					if (current && current.attempt_count < dunningAttempt) {
						await internalAdapter.updateInvoicePaymentAttempt(
							stripPrefix(current.id),
							{
								attempt_count: dunningAttempt,
								next_payment_attempt: current.next_payment_attempt,
							},
						);
					}
				}
				return confirmed;
			},
			event: (updatedPaymentIntent) =>
				updatedPaymentIntent
					? {
							type: EventsEnum.PAYMENT_INTENT_UPDATED,
							data: {
								payment_intent: updatedPaymentIntent,
								previous_attributes: { status: paymentIntent.status },
							},
							object_type: "payment_intent",
							object_id: paymentIntent.id,
							api_version: context.version,
							request_id: `job:${job.id}`,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.PAYMENT_INTENT_UPDATED,
								`${paymentIntent.id}:confirmed:${updatedPaymentIntent.latest_attempt?.id ?? job.id}`,
							),
						}
					: null,
		},
	);

	const confirmedPaymentIntent = paymentIntentConfirmed.result;
	if (!confirmedPaymentIntent) {
		if (stoppedPaymentIntent) {
			await runCanceledInvoicePaymentIntentEffects(
				context,
				[stoppedPaymentIntent],
				stopReason,
			);
		}
		return;
	}

	await runWorkerPostCommitEffects(
		context,
		paymentIntentConfirmed.event,
		"payment_intent.confirmed.auto_charge",
		async () => {
			emitEvent(context, {
				type: "payment_intent.confirmed",
				data: buildEventData({
					domain: "payment_intent",
					action: "confirmed",
					resource: confirmedPaymentIntent,
					apiEvent: getWorkerApiEventMeta(paymentIntentConfirmed.event),
				}),
			});

			await internalAdapter.createAuditLog({
				action: AuditAction.UPDATE,
				actor_type: AuditActor.SYSTEM,
				object_type: "payment_intent",
				object_id: paymentIntent.id,
				changes: {
					before: paymentIntent,
					after: confirmedPaymentIntent,
				},
				api_version: context.version,
				...getWorkerAuditMetadata(paymentIntentConfirmed.event?.request_id),
			});
		},
	);

	try {
		await enqueueAttemptSend(
			{ internalAdapter },
			queues,
			paymentRoute,
			confirmedPaymentIntent,
		);
	} catch (error) {
		await recoverWorkerPaymentIntentInitiationFailure(
			adapter,
			internalAdapter,
			paymentIntent.id,
			routeErrorSource(paymentRoute),
		);

		throw error;
	}
};

export const settleExhaustedInvoiceAutoCharge = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	job: Job<InvoiceJobData>,
	cause: unknown,
) => {
	// SAFETY: the invoice worker's final-failure hook calls this only after checking `job.data.type === "auto_charge"`.
	const { data } = job.data as Extract<InvoiceJobData, { type: "auto_charge" }>;
	const invoice = await internalAdapter.findInvoiceById(data.invoice_id);
	if (!invoice) return;
	return runOnRowClock(internalAdapter, invoice.test_clock_id, () =>
		settleExhaustedAutoCharge(context, internalAdapter, adapter, job, cause),
	);
};

const settleExhaustedAutoCharge = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	job: Job<InvoiceJobData>,
	cause: unknown,
) => {
	// SAFETY: only settleExhaustedInvoiceAutoCharge calls this, with an auto_charge job.
	const { data } = job.data as Extract<InvoiceJobData, { type: "auto_charge" }>;
	const requestId = `job:${job.id}`;
	const settled = await runWithTransaction(
		adapter,
		async () => {
			await internalAdapter.lockInvoiceWithOwners(data.invoice_id);
			const invoice = await internalAdapter.findInvoiceById(data.invoice_id);
			if (invoice?.status !== InvoiceStatus.OPEN) return null;
			const open = (
				await internalAdapter.findPaymentIntentsByInvoice(invoice.id)
			).filter((intent) =>
				OPEN_INVOICE_PAYMENT_INTENT_STATUSES.includes(intent.status),
			);
			const linked = open.find(
				(intent) =>
					stripPrefix(intent.id) ===
					stripPrefix(invoice.payment_intent_id ?? ""),
			);
			const payer = linked
				? await internalAdapter.findPaymentIntentPayer(linked.id)
				: null;
			const error = paymentErrorFromCause(
				context,
				payer?.provider ? { provider: payer.provider } : null,
				cause,
				now(),
				"payment_initiation_failed",
			);
			const failureOptions = {
				apiVersion: context.version,
				requestId,
				error: { code: error.code, message: error.message },
				dunning: dunningPolicyOf(context),
			};
			if (linked) {
				if (!(await isUnsentPaymentIntent(internalAdapter, linked))) {
					return null;
				}
				const priorAttempts =
					await internalAdapter.listPaymentAttemptsForIntent(linked.id);
				if (priorAttempts.length === 0) {
					const canceled = await cancelUnsentPaymentIntentInTransaction(
						{ adapter, internalAdapter },
						linked,
						{
							apiVersion: context.version,
							requestId,
							audit: {
								actor_type: AuditActor.SYSTEM,
								...getWorkerAuditMetadata(requestId),
							},
						},
						"payment_initiation_failed",
					);
					if (!canceled) return null;
					const failure = await recordInvoicePaymentFailure(
						internalAdapter,
						canceled.paymentIntent,
						failureOptions,
					);
					return { canceled, failure };
				}
				if (
					data.payment_method_changed ||
					!invoice.auto_advance ||
					invoice.due_date !== null ||
					invoice.amount_due <= 0
				) {
					return null;
				}
				const failure = await recordUnstartedInvoiceChargeFailure(
					internalAdapter,
					invoice,
					data.dunning_attempt ?? 1,
					failureOptions,
				);
				return { canceled: null, failure };
			}
			if (
				data.payment_method_changed ||
				open.length > 0 ||
				!invoice.auto_advance ||
				invoice.due_date !== null ||
				invoice.amount_due <= 0
			) {
				return null;
			}
			const failure = await recordUnstartedInvoiceChargeFailure(
				internalAdapter,
				invoice,
				data.dunning_attempt ?? 1,
				failureOptions,
			);
			return { canceled: null, failure };
		},
		{ requireTransaction: true },
	);
	if (!settled) return;
	if (settled.canceled) {
		await runCanceledInvoicePaymentIntentEffects(
			context,
			[settled.canceled],
			"payment_initiation_failed",
		);
	}
	await runInvoicePaymentFailureEffects(context, settled.failure);
};

export const handleInvoiceVoid = async (
	context: PaymentContext,
	job: Job<InvoiceJobData>,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	// SAFETY: the invoice worker routes jobs by `job.data.type`, so this handler only receives void jobs.
	const { data } = job.data as Extract<InvoiceJobData, { type: "void" }>;

	const invoice = await internalAdapter.findInvoiceById(data.invoice_id);
	if (!invoice) return;

	if (invoice.status === "VOID" || invoice.status === "PAID") return;

	let balanceEvents: InvoiceFinalizationBalance["events"] = [];
	const invoiceVoided = await atomicStateChange(adapter, internalAdapter, {
		requireTransaction: true,
		execute: async () => {
			const voided = await internalAdapter.voidInvoice(data.invoice_id);
			if (!voided) return null;
			const returned = await internalAdapter.returnAppliedInvoiceBalance(
				data.invoice_id,
				{ apiVersion, requestId: `job:${job.id}` },
			);
			balanceEvents = returned?.events ?? [];
			return voided;
		},
		event: (inv) =>
			inv
				? {
						type: EventsEnum.INVOICE_VOIDED,
						data: { invoice: inv },
						object_type: "invoice",
						object_id: data.invoice_id,
						api_version: apiVersion,
						request_id: `job:${job.id}`,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.INVOICE_VOIDED,
							data.invoice_id,
						),
					}
				: null,
	});

	const voidedInvoice = invoiceVoided.result;
	if (!voidedInvoice) return;

	await runWorkerResourceTransitionEffects({
		context,
		internalAdapter,
		change: { result: voidedInvoice, event: invoiceVoided.event },
		scope: "invoice.voided",
		runtimeType: "invoice.voided",
		domain: "invoice",
		action: "voided",
		objectType: "invoice",
		objectId: data.invoice_id,
		before: invoice,
	});
	await runCustomerBalanceEffects(context, { events: balanceEvents });
};

const DUNNING_SWEEP_BATCH_LIMIT = 100;
const MS_PER_DAY = 86_400_000;

export type InvoiceDunningOutcome =
	| "reminded"
	| "uncollectible"
	| "deferred"
	| "skipped";

export const runInvoiceDunningAction = async (
	context: PaymentContext,
	invoice: InvoiceResponse,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
): Promise<InvoiceDunningOutcome> => {
	if (
		invoice.status !== "OPEN" ||
		!invoice.auto_advance ||
		invoice.collection_method !== "SEND_INVOICE" ||
		invoice.due_date === null
	) {
		return "skipped";
	}
	const dueDate = invoice.due_date;

	const { zone, config } = await resolveInvoiceDunningState(
		internalAdapter,
		invoice.id,
		dunningPolicyOf(context),
	);
	const action = planDunningAction({
		dueDate,
		attemptCount: invoice.attempt_count,
		now: Math.floor(now().getTime() / 1000),
		offsetsDays: config.invoiceReminders.offsetsDays,
		uncollectibleAfterDays: config.invoiceReminders.uncollectibleAfterDays,
		snapStage: (at) =>
			Math.floor(
				snapToWindow(new Date(at * 1000), {
					zone,
					invoiceId: stripPrefix(invoice.id),
					config,
				}).getTime() / 1000,
			),
	});

	if (action.kind === "uncollectible") {
		const requestId = "job:invoice_dunning_sweep";
		let paymentInFlight = false;
		const failedIntents: FailedDunningPaymentIntent[] = [];
		const marked = await atomicStateChange(adapter, internalAdapter, {
			requireTransaction: true,
			execute: async () => {
				await internalAdapter.lockInvoiceWithOwners(invoice.id);
				const linked = await internalAdapter.findPaymentIntentsByInvoice(
					invoice.id,
				);
				paymentInFlight = linked.some((intent) =>
					IN_FLIGHT_PAYMENT_INTENT_STATUSES.includes(intent.status),
				);
				if (paymentInFlight) return null;
				const uncollectible = await internalAdapter.markUncollectible(
					invoice.id,
				);
				if (!uncollectible) return null;
				const exhaustedIntents = await failInvoiceOpenIntentsInTransaction(
					{
						adapter,
						internalAdapter,
						paymentRegistry: context.paymentRegistry,
					},
					invoice.id,
					{ apiVersion, requestId },
				);
				failedIntents.push(...exhaustedIntents);
				const before = uncollectible.subscription_id
					? await internalAdapter.findSubscriptionById(
							uncollectible.subscription_id,
						)
					: null;
				const after =
					before && canApplySubscriptionEvent(before.status, MARK_UNPAID)
						? await internalAdapter.updateSubscriptionStatus(
								stripPrefix(before.id),
								{ status: transitionSubscription(before.status, MARK_UNPAID) },
								SUBSCRIPTION_MARK_UNPAID_SOURCES,
							)
						: null;
				if (after) {
					await emitCustomerStateChanged(
						{ internalAdapter, version: apiVersion, requestId },
						after.customer_id,
					);
				}
				return {
					invoice: uncollectible,
					unpaid: before && after ? { before, after } : null,
				};
			},
			event: (marking) =>
				marking
					? {
							type: EventsEnum.INVOICE_MARKED_UNCOLLECTIBLE,
							data: { invoice: marking.invoice },
							object_type: "invoice",
							object_id: invoice.id,
							api_version: apiVersion,
							request_id: requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.INVOICE_MARKED_UNCOLLECTIBLE,
								invoice.id,
							),
						}
					: null,
			afterEvent: async ({ result: marking }) => {
				if (!marking?.unpaid) return null;
				const event = await internalAdapter.createEvent({
					type: EventsEnum.SUBSCRIPTION_UPDATED,
					data: {
						subscription: marking.unpaid.after,
						previous_attributes: { status: marking.unpaid.before.status },
					},
					object_type: "subscription",
					object_id: stripPrefix(marking.unpaid.after.id),
					api_version: apiVersion,
					request_id: requestId,
					idempotency_key: generateEventIdempotencyKey(
						EventsEnum.SUBSCRIPTION_UPDATED,
						`${stripPrefix(marking.unpaid.after.id)}:unpaid:${stripPrefix(invoice.id)}`,
					),
				});
				await auditWorkerSubscription(
					internalAdapter,
					event,
					marking.unpaid.before,
					marking.unpaid.after,
				);
				await stageBenefitWork(
					context,
					event.id,
					marking.unpaid.after.id,
					"revoke",
				);
				return event;
			},
		});

		if (paymentInFlight) return "deferred";

		const marking = marked.result;
		if (!marking) return "skipped";

		await runDunningFailedIntentEffects(context, failedIntents);

		await runWorkerResourceTransitionEffects({
			context,
			internalAdapter,
			change: { result: marking.invoice, event: marked.event },
			scope: "invoice.marked_uncollectible",
			runtimeType: "invoice.marked_uncollectible",
			domain: "invoice",
			action: "marked_uncollectible",
			objectType: "invoice",
			objectId: invoice.id,
			before: invoice,
		});

		if (marking.unpaid) {
			const { before, after } = marking.unpaid;
			await runWorkerResourceTransitionEffects({
				context,
				internalAdapter,
				change: { result: after, event: marked.afterEvent ?? null },
				scope: "subscription.updated.uncollectible",
				runtimeType: "subscription.updated",
				domain: "subscription",
				action: "updated",
				objectType: "subscription",
				objectId: after.id,
				before,
			});
			if (billingSmsEnabled(context, "subscriptionUnpaid"))
				await notifySubscriptionUnpaid(
					context,
					internalAdapter,
					queues,
					marking.invoice,
					after.id,
					config.invoiceReminders.offsetsDays.length,
					false,
				);
		}
		return "uncollectible";
	}

	if (action.kind !== "remind") return "skipped";

	const nextReminder = {
		attempt_count: action.attemptCount,
		next_payment_attempt: action.nextAttemptAt,
	};

	const sms = billingSmsEnabled(context, "invoiceReminder");
	const token =
		invoice.customer_email || sms
			? await internalAdapter.findInvoicePaymentToken(invoice.id)
			: null;
	const paymentLink =
		token && context.baseURL
			? buildInvoiceEmailPaymentUrl(
					context.baseURL,
					token,
					invoice.subscription_id,
				)
			: undefined;
	if (!paymentLink) {
		if (!invoice.customer_email) {
			await internalAdapter.updateInvoicePaymentAttempt(
				invoice.id,
				nextReminder,
			);
			return "skipped";
		}
		context.logger.warn(
			"Skipping dunning reminder: no payment link (missing baseURL or payment token). The invoice cannot be collected over email until this is fixed.",
			{
				invoice: { invoiceId: invoice.id },
				details: {
					hasBaseUrl: Boolean(context.baseURL),
					hasPaymentToken: Boolean(token),
				},
			},
		);
		return "skipped";
	}

	const notice = {
		type: "invoice.reminder" as const,
		customer_id: invoice.customer_id,
		data: {
			invoice_id: invoice.id,
			invoice_number: finalizedInvoiceNumber(invoice),
			amount_due: invoice.amount_due,
			amount_paid: invoice.amount_paid,
			currency: invoice.currency,
			payment_link: paymentLink,
			due_date: dueDate,
			stage: action.stage,
		},
	};
	const [smsQueued] = await Promise.all([
		sms &&
			enqueueBillingSms(
				context,
				notice,
				`invoice-reminder-${stripPrefix(invoice.id)}-${action.attemptCount}`,
				undefined,
				action.nextAttemptAt,
			),
		invoice.customer_email &&
			enqueueEmail(queues, { ...notice, to: invoice.customer_email }),
	]);

	// Advanced only after enqueue, so a crash re-sends rather than skipping the stage.
	await internalAdapter.updateInvoicePaymentAttempt(invoice.id, nextReminder);
	if (!invoice.customer_email && !smsQueued) return "skipped";
	const reminderEvent = await internalAdapter.createEvent({
		type: EventsEnum.INVOICE_PAYMENT_REMINDER,
		data: {
			invoice,
			stage: action.stage,
			attempt: action.attemptCount,
			due_date: dueDate,
		},
		object_type: "invoice",
		object_id: invoice.id,
		api_version: apiVersion,
		request_id: "job:invoice_dunning_sweep",
		idempotency_key: generateEventIdempotencyKey(
			EventsEnum.INVOICE_PAYMENT_REMINDER,
			`${stripPrefix(invoice.id)}:${action.attemptCount}`,
		),
	});
	await enqueueWebhookDeliveriesForEvent(reminderEvent, {
		internalAdapter,
		internalQueues: queues,
	});
	return "reminded";
};

export const handleInvoiceDunningSweep = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	const nowMs = now().getTime();
	const scanLeadDays = Math.max(
		dunningScanLeadDays(context.dunning.invoiceReminders.offsetsDays),
		(await internalAdapter.hasDunningOverrides())
			? MAX_DUNNING_REMINDER_OFFSET_DAYS
			: 0,
	);
	const before = new Date(nowMs + scanLeadDays * MS_PER_DAY);

	const batch = await internalAdapter.findInvoicesForDunning(
		before,
		DUNNING_SWEEP_BATCH_LIMIT,
	);

	let reminded = 0;
	let uncollectible = 0;
	let deferred = 0;

	for (const invoice of batch) {
		try {
			const outcome = await runInvoiceDunningAction(
				context,
				invoice,
				internalAdapter,
				queues,
				adapter,
				apiVersion,
			);
			if (outcome === "reminded") reminded += 1;
			else if (outcome === "uncollectible") uncollectible += 1;
			else if (outcome === "deferred") deferred += 1;
		} catch (error) {
			context.logger.error(
				error instanceof Error ? error : new Error(String(error)),
				{
					invoice: { invoiceId: invoice.id },
					details: { operation: "invoice_dunning_sweep" },
				},
			);
		}
	}

	return {
		scanned: batch.length,
		processed: batch.length,
		reminded,
		uncollectible,
		deferred,
	};
};
