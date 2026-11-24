import { randomUUID } from "node:crypto";

import { TestClocksDisabledError } from "@senly/errors";
import type { JobsOptions, Queue } from "bullmq";

import { currentClock, now, realClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import { hashProviderPayload } from "@/core/providers/provider-events";
import type { WebhookDeliveryResponse } from "@/core/schemas";
import type {
	C2BConfirmationVerificationJobData,
	C2BHeldConfirmationJobData,
	C2BTransactionStatusVerificationJobData,
	EmailJobData,
	InternalQueues,
	InvoiceAutoChargeJobData,
	InvoiceFinalizeJobData,
	InvoiceJobData,
	InvoiceVoidJobData,
	MeterUsageRebuildJobData,
	PaymentCallbackJobData,
	PaymentInitiationJobData,
	PaymentJobData,
	PaymentStatusCheckJobData,
	RefundInitiationJobData,
	PayoutInitiationJobData,
	PayoutResultJobData,
	PayoutStatusCheckJobData,
	RefundResultJobData,
	RefundReversalStatusCheckJobData,
	StkPromptChargeCheckJobData,
	StkReceiptVerificationJobData,
	SubscriptionCancelJobData,
	SubscriptionDunningJobData,
	SubscriptionDunningReminderJobData,
	SubscriptionJobData,
	SubscriptionIncompleteExpiryJobData,
	SubscriptionPauseResumeJobData,
	SubscriptionRenewalJobData,
	SubscriptionThresholdCheckJobData,
	SubscriptionTrialEndJobData,
	SubscriptionReminderJobData,
	TestClockAdvanceJobData,
	TestClockJobData,
	WebhookDeliveryJobData,
	WebhookJobData,
} from "@/core/types/queues.interface";

const queuedOnce = (id: string, opts?: JobsOptions): JobsOptions =>
	opts?.jobId === undefined ? { deduplication: { id }, ...opts } : { ...opts };

const releaseJobId = async (
	queue: Queue,
	jobId: string,
	options: { replaceDelayed: boolean },
) => {
	const state = await queue.getJobState(jobId);
	if (
		state === "completed" ||
		state === "failed" ||
		(options.replaceDelayed && state === "delayed")
	) {
		await queue.remove(jobId);
	}
};

export const enqueueWebhookDelivery = async (
	queues: InternalQueues,
	data: WebhookDeliveryJobData,
	opts?: JobsOptions,
) => {
	const jobData: WebhookJobData = { type: "delivery", data };

	return queues.webhook.add(`webhook:deliver:${data.endpoint_id}`, jobData, {
		jobId: `wh-${data.delivery_id}`,
		...opts,
	});
};

export const webhookDeliveryJobData = (
	delivery: WebhookDeliveryResponse,
): WebhookDeliveryJobData => ({
	delivery_id: delivery.id,
	endpoint_id: stripPrefix(delivery.endpoint_id),
});

export const replayWebhookDeliveryJob = async (
	queues: InternalQueues,
	data: WebhookDeliveryJobData,
) => {
	await queues.webhook.remove(`wh-${data.delivery_id}`);
	return enqueueWebhookDelivery(queues, data);
};

export const requeueWebhookDelivery = async (
	queues: InternalQueues,
	data: WebhookDeliveryJobData,
) => {
	const jobId = `wh-${data.delivery_id}`;
	const state = await queues.webhook.getJobState(jobId);
	if (state === "failed") {
		const failed = await queues.webhook.getJob(jobId);
		if (
			failed?.finishedOn !== undefined &&
			failed.finishedOn > realClock.now().getTime() - 60_000
		) {
			return;
		}
	}
	if (state === "completed" || state === "failed") {
		return replayWebhookDeliveryJob(queues, data);
	}
	return enqueueWebhookDelivery(queues, data);
};

export const enqueueWebhookReconciliation = async (
	queues: InternalQueues,
	opts?: JobsOptions,
) => {
	const jobData: WebhookJobData = { type: "reconcile_pending" };

	return queues.webhook.add(
		"webhook:reconcile",
		jobData,
		queuedOnce("webhook-reconcile", opts),
	);
};

export const enqueuePaymentInitiation = async (
	queues: InternalQueues,
	data: PaymentInitiationJobData,
	opts?: JobsOptions,
) => {
	const jobData: PaymentJobData = { type: "payment_initiation", data };
	return queues.payment.add(`payment:initiate:${data.provider}`, jobData, {
		jobId: data.initiation_attempt
			? `pay-init-${data.payment_intent_id}-${data.initiation_attempt}`
			: `pay-init-${data.payment_intent_id}`,
		...opts,
	});
};

export const enqueuePaymentCallback = async (
	queues: InternalQueues,
	data: PaymentCallbackJobData,
	opts?: JobsOptions,
) => {
	const jobData: PaymentJobData = { type: "callback", data };
	return queues.payment.add(`payment:callback:${data.provider}`, jobData, {
		priority: 1,
		...queuedOnce(`cb-${data.provider_event_id}`, opts),
	});
};

export const enqueuePaymentStatusCheck = async (
	queues: InternalQueues,
	data: PaymentStatusCheckJobData,
	opts?: JobsOptions,
) => {
	const jobData: PaymentJobData = { type: "status_check", data };
	return queues.payment.add(`payment:status_check:${data.provider}`, jobData, {
		jobId: `sc-${data.payment_intent_id}-${realClock.now().getTime()}`,
		...opts,
	});
};

export const refundInitiationJobId = (refundId: string, attempt = 1) =>
	attempt > 1
		? `refund-init-${refundId}-${attempt}`
		: `refund-init-${refundId}`;

export const enqueueRefundInitiation = async (
	queues: InternalQueues,
	data: RefundInitiationJobData,
	opts?: JobsOptions,
) => {
	const jobData: PaymentJobData = { type: "refund_initiation", data };
	return queues.payment.add(`refund:initiate:${data.provider}`, jobData, {
		jobId: refundInitiationJobId(data.refund_id),
		...opts,
	});
};

export const requeueRefundInitiation = async (
	queues: InternalQueues,
	data: RefundInitiationJobData,
	attempt: number,
) => {
	const jobId = refundInitiationJobId(data.refund_id, attempt);
	await releaseJobId(queues.payment, jobId, { replaceDelayed: false });
	return enqueueRefundInitiation(queues, data, { jobId });
};

export const refundReceiptLookupJobId = (
	refundId: string,
	lookupAttempt: number,
) => `refund-init-${refundId}-receipt-${lookupAttempt}`;

export const requeueRefundReceiptLookup = async (
	queues: InternalQueues,
	data: RefundInitiationJobData,
	lookupAttempt: number,
) => {
	const jobId = refundReceiptLookupJobId(data.refund_id, lookupAttempt);
	await releaseJobId(queues.payment, jobId, { replaceDelayed: false });
	return enqueueRefundInitiation(queues, data, { jobId });
};

export const wakeRefundReceiptLookup = async (
	queues: InternalQueues,
	data: RefundInitiationJobData,
	lookupAttempt: number,
) => {
	const parked = await queues.payment.getJob(
		refundReceiptLookupJobId(data.refund_id, lookupAttempt),
	);
	if (parked && (await parked.isDelayed())) {
		try {
			await parked.promote();
		} catch (error) {
			if (await parked.isDelayed()) throw error;
		}
		return;
	}
	await requeueRefundReceiptLookup(queues, data, lookupAttempt);
};

export const refundStatusResultJobId = (
	providerEventId: string,
	queryOriginatorConversationId: string,
) =>
	`refund-result-${hashProviderPayload({
		provider_event_id: providerEventId,
		originator_conversation_id: queryOriginatorConversationId,
	})}`;

export const enqueueRefundResult = async (
	queues: InternalQueues,
	data: RefundResultJobData,
	opts?: JobsOptions,
) => {
	const jobData: PaymentJobData = { type: "refund_result", data };
	return queues.payment.add(`refund:result:${data.provider}`, jobData, {
		priority: 1,
		...queuedOnce(`refund-result-${data.provider_event_id}`, opts),
	});
};

const REFUND_REVERSAL_STATUS_CHECK_THROTTLE_MS = 5 * 60_000;

export const enqueueRefundReversalStatusCheck = async (
	queues: InternalQueues,
	data: RefundReversalStatusCheckJobData,
) => {
	const jobData: PaymentJobData = {
		type: "refund_reversal_status_check",
		data,
	};
	return queues.payment.add("refund:reversal_status_check", jobData, {
		deduplication: {
			id: `refund-tsq-${data.refund_id}`,
			ttl: REFUND_REVERSAL_STATUS_CHECK_THROTTLE_MS,
		},
	});
};

export const payoutInitiationJobId = (payoutId: string) =>
	`payout-init-${payoutId}`;

export const enqueuePayoutInitiation = async (
	queues: InternalQueues,
	data: PayoutInitiationJobData,
	opts?: JobsOptions,
) => {
	const jobData: PaymentJobData = { type: "payout_initiation", data };
	return queues.payment.add(`payout:initiate:${data.provider}`, jobData, {
		jobId: payoutInitiationJobId(data.payout_id),
		...opts,
	});
};

export const requeuePayoutInitiation = async (
	queues: InternalQueues,
	data: PayoutInitiationJobData,
) => {
	const jobId = payoutInitiationJobId(data.payout_id);
	await releaseJobId(queues.payment, jobId, { replaceDelayed: false });
	return enqueuePayoutInitiation(queues, data, { jobId });
};

export const payoutStatusResultJobId = (
	providerEventId: string,
	queryOriginatorConversationId: string,
) =>
	`payout-result-${hashProviderPayload({
		provider_event_id: providerEventId,
		originator_conversation_id: queryOriginatorConversationId,
	})}`;

export const enqueuePayoutResult = async (
	queues: InternalQueues,
	data: PayoutResultJobData,
	opts?: JobsOptions,
) => {
	const jobData: PaymentJobData = { type: "payout_result", data };
	return queues.payment.add(`payout:result:${data.provider}`, jobData, {
		priority: 1,
		...queuedOnce(`payout-result-${data.provider_event_id}`, opts),
	});
};

const PAYOUT_STATUS_CHECK_THROTTLE_MS = 5 * 60_000;

export const enqueuePayoutStatusCheck = async (
	queues: InternalQueues,
	data: PayoutStatusCheckJobData,
) => {
	const jobData: PaymentJobData = { type: "payout_status_check", data };
	return queues.payment.add("payout:status_check", jobData, {
		deduplication: {
			id: `payout-tsq-${data.payout_id}`,
			ttl: PAYOUT_STATUS_CHECK_THROTTLE_MS,
		},
	});
};

export const enqueueC2BConfirmationVerification = async (
	queues: InternalQueues,
	data: C2BConfirmationVerificationJobData,
	opts?: JobsOptions,
) => {
	const jobData: PaymentJobData = {
		type: "c2b_confirmation_verification",
		data,
	};
	return queues.payment.add("payment:c2b_verify:DARAJA", jobData, {
		jobId: `c2b-verify-${data.transaction_id}-${data.attempt}`,
		...opts,
	});
};

export const enqueueC2BTransactionStatusVerification = async (
	queues: InternalQueues,
	data: C2BTransactionStatusVerificationJobData,
	opts?: JobsOptions,
) => {
	const jobData: PaymentJobData = {
		type: "c2b_transaction_status_verification",
		data,
	};
	return queues.payment.add("payment:c2b_status_verify:DARAJA", jobData, {
		jobId: `c2b-status-verify-${data.transaction_id}-${data.attempt}${data.retry ? `-u${data.checks?.unavailable_checks ?? 0}` : ""}`,
		...opts,
	});
};

export const HELD_C2B_RECHECK_MS = 5 * 60_000;

export const enqueueHeldC2BConfirmation = async (
	queues: InternalQueues,
	data: C2BHeldConfirmationJobData,
) => {
	const jobData: PaymentJobData = { type: "c2b_held_confirmation", data };
	return queues.payment.add("payment:c2b_held:DARAJA", jobData, {
		jobId: `c2b-held-${data.transaction_id}`,
		delay: HELD_C2B_RECHECK_MS,
	});
};

export const enqueueStkReceiptVerification = async (
	queues: InternalQueues,
	data: StkReceiptVerificationJobData,
	opts?: JobsOptions,
) => {
	const jobData: PaymentJobData = { type: "stk_receipt_verification", data };
	return queues.payment.add("payment:stk_receipt_verify:DARAJA", jobData, {
		jobId: `stk-receipt-verify-${data.callback.payment_intent_id}-${data.callback.provider_receipt_number}-${data.attempt}`,
		...opts,
	});
};

export const enqueueStkPromptChargeCheck = async (
	queues: InternalQueues,
	data: StkPromptChargeCheckJobData,
	opts?: JobsOptions,
) => {
	const jobData: PaymentJobData = { type: "stk_prompt_charge_check", data };
	return queues.payment.add("payment:stk_prompt_charge_check:DARAJA", jobData, {
		jobId: `stk-prompt-charge-check-${stripPrefix(data.payment_intent_id)}-${data.checkout_request_id}-${data.attempt}`,
		...opts,
	});
};

export const enqueueInvoiceFinalize = async (
	queues: InternalQueues,
	data: InvoiceFinalizeJobData,
	opts?: JobsOptions,
) => {
	const jobData: InvoiceJobData = { type: "finalize", data };
	return queues.invoice.add(
		"invoice:finalize",
		jobData,
		queuedOnce(`inv-fin-${data.invoice_id}`, opts),
	);
};

export const enqueueInvoiceAutoCharge = async (
	queues: InternalQueues,
	data: InvoiceAutoChargeJobData,
	opts?: JobsOptions,
) => {
	const jobData: InvoiceJobData = { type: "auto_charge", data };
	return queues.invoice.add(
		"invoice:auto_charge",
		jobData,
		queuedOnce(`inv-ac-${data.invoice_id}`, opts),
	);
};

export const enqueueInvoiceDunningCharge = async (
	queues: InternalQueues,
	data: InvoiceAutoChargeJobData,
	attempt: number,
) => {
	const jobId = `inv-ac-${data.invoice_id}-dun-${attempt}`;
	await releaseJobId(queues.invoice, jobId, { replaceDelayed: false });
	return enqueueInvoiceAutoCharge(queues, data, { jobId });
};

export const enqueueInvoiceVoid = async (
	queues: InternalQueues,
	data: InvoiceVoidJobData,
	opts?: JobsOptions,
) => {
	const jobData: InvoiceJobData = { type: "void", data };
	return queues.invoice.add(
		"invoice:void",
		jobData,
		queuedOnce(`inv-void-${data.invoice_id}`, opts),
	);
};

export const enqueueMeterUsageRebuild = async (
	queues: InternalQueues,
	data: MeterUsageRebuildJobData,
	opts?: JobsOptions,
) => {
	const jobData: SubscriptionJobData = { type: "meter_usage_rebuild", data };
	return queues.subscription.add("meter:usage_rebuild", jobData, {
		jobId: `meter-rebuild-${stripPrefix(data.meter_id)}-${data.customer_id ? stripPrefix(data.customer_id) : "all"}-${randomUUID()}`,
		...opts,
	});
};

export const enqueueSubscriptionRenewal = async (
	queues: InternalQueues,
	data: SubscriptionRenewalJobData,
	opts?: JobsOptions,
) => {
	const jobData: SubscriptionJobData = { type: "renewal", data };
	return queues.subscription.add(
		"subscription:renewal",
		jobData,
		queuedOnce(
			`sub-renew-${data.subscription_id}-${Math.floor(Date.parse(data.period_end) / 1000)}`,
			opts,
		),
	);
};

export const enqueueSubscriptionTrialEnd = async (
	queues: InternalQueues,
	data: SubscriptionTrialEndJobData,
	opts?: JobsOptions,
) => {
	const jobData: SubscriptionJobData = { type: "trial_end", data };
	return queues.subscription.add(
		"subscription:trial_end",
		jobData,
		queuedOnce(`sub-trial-${data.subscription_id}`, opts),
	);
};

const subscriptionDunningJobId = (data: SubscriptionDunningJobData) =>
	`sub-dun-${stripPrefix(data.subscription_id)}-${stripPrefix(data.invoice_id)}-${data.attempt}`;

export const enqueueSubscriptionDunning = async (
	queues: InternalQueues,
	data: SubscriptionDunningJobData,
	opts?: JobsOptions,
) => {
	const jobData: SubscriptionJobData = { type: "dunning", data };
	return queues.subscription.add("subscription:dunning", jobData, {
		jobId: subscriptionDunningJobId(data),
		...opts,
	});
};

export const requeueSubscriptionDunning = async (
	queues: InternalQueues,
	data: SubscriptionDunningJobData,
	delay: number,
) => {
	await releaseJobId(queues.subscription, subscriptionDunningJobId(data), {
		replaceDelayed: false,
	});
	return enqueueSubscriptionDunning(queues, data, { delay });
};

export const enqueueSubscriptionCancel = async (
	queues: InternalQueues,
	data: SubscriptionCancelJobData,
	opts?: JobsOptions,
) => {
	const jobData: SubscriptionJobData = { type: "cancel", data };
	return queues.subscription.add(
		"subscription:cancel",
		jobData,
		queuedOnce(`sub-cancel-${data.subscription_id}`, opts),
	);
};

export const enqueueSubscriptionPause = async (
	queues: InternalQueues,
	data: SubscriptionPauseResumeJobData,
	opts?: JobsOptions,
) => {
	const jobData: SubscriptionJobData = { type: "pause", data };
	return queues.subscription.add(
		"subscription:pause",
		jobData,
		queuedOnce(`sub-pause-${data.subscription_id}`, opts),
	);
};

export const enqueueSubscriptionResume = async (
	queues: InternalQueues,
	data: SubscriptionPauseResumeJobData,
	opts?: JobsOptions,
) => {
	const jobData: SubscriptionJobData = { type: "resume", data };
	return queues.subscription.add(
		"subscription:resume",
		jobData,
		queuedOnce(`sub-resume-${data.subscription_id}`, opts),
	);
};

export const requeueSubscriptionResume = async (
	queues: InternalQueues,
	data: SubscriptionPauseResumeJobData,
	resumesAt: number | null,
) => {
	const jobId = `sub-resume-${data.subscription_id}-${resumesAt}`;
	await releaseJobId(queues.subscription, jobId, { replaceDelayed: false });
	return enqueueSubscriptionResume(queues, data, { jobId });
};

export const enqueueSubscriptionIncompleteExpiry = async (
	queues: InternalQueues,
	data: SubscriptionIncompleteExpiryJobData,
) => {
	const jobData: SubscriptionJobData = { type: "incomplete_expiry", data };
	return queues.subscription.add(
		"subscription:incomplete_expiry",
		jobData,
		queuedOnce(`sub-incomplete-expiry-${data.subscription_id}`, {
			removeOnComplete: true,
		}),
	);
};

export const enqueueSubscriptionReminder = async (
	queues: InternalQueues,
	data: SubscriptionReminderJobData,
) => {
	const jobData: SubscriptionJobData = { type: "reminder", data };
	return queues.subscription.add(
		"subscription:reminder",
		jobData,
		queuedOnce(
			`sub-reminder-${data.kind}-${stripPrefix(data.subscription_id)}-${Date.parse(data.period_end)}`,
			{ removeOnComplete: true },
		),
	);
};

export const enqueueTestClockAdvance = async (
	queues: InternalQueues,
	data: TestClockAdvanceJobData,
) => {
	if (!queues.testClock) throw new TestClocksDisabledError();
	const jobData: TestClockJobData = { type: "test_clock_advance", data };
	return queues.testClock.add("test_clock:advance", jobData, {
		jobId: `clock-advance-${stripPrefix(data.test_clock_id)}-${randomUUID()}`,
		attempts: 1,
	});
};

export const enqueueEmail = async (
	queues: InternalQueues,
	data: EmailJobData,
	opts?: JobsOptions,
) => {
	if (!queues.email) {
		return null;
	}

	const clock = currentClock();
	const job: EmailJobData =
		clock.testClockId === null
			? data
			: { ...data, clock_time: Math.floor(clock.now().getTime() / 1000) };

	return queues.email.add(`email:${job.type}`, job, {
		jobId: `email-${data.type}-${data.customer_id}-${randomUUID()}`,
		...opts,
	});
};

const onTestClock = () => currentClock().testClockId !== null;

export const scheduleSubscriptionRenewal = async (
	queues: InternalQueues,
	data: SubscriptionRenewalJobData,
	renewAt: Date,
) => {
	if (onTestClock()) return null;
	const delay = Math.max(0, renewAt.getTime() - now().getTime());
	return enqueueSubscriptionRenewal(queues, data, { delay });
};

export const scheduleSubscriptionTrialEnd = async (
	queues: InternalQueues,
	data: SubscriptionTrialEndJobData,
	trialEnd: Date,
) => {
	if (onTestClock()) return null;
	const delay = Math.max(0, trialEnd.getTime() - now().getTime());
	return enqueueSubscriptionTrialEnd(queues, data, { delay });
};

const THRESHOLD_CHECK_DEBOUNCE_MS = 2_000;

export const enqueueSubscriptionThresholdCheck = async (
	queues: InternalQueues,
	data: SubscriptionThresholdCheckJobData,
	onTestClockRow: boolean,
) => {
	const jobData: SubscriptionJobData = { type: "threshold_check", data };
	return queues.subscription.add("subscription:threshold_check", jobData, {
		jobId: `sub-threshold-${data.subscription_id}-${randomUUID()}`,
		deduplication: {
			id: `sub-threshold-${data.subscription_id}`,
			keepLastIfActive: true,
		},
		delay: onTestClockRow ? 0 : THRESHOLD_CHECK_DEBOUNCE_MS,
	});
};

export const scheduleDunningAttemptAt = async (
	queues: InternalQueues,
	data: SubscriptionDunningJobData,
	at: Date,
) => {
	if (onTestClock()) return null;
	await releaseJobId(queues.subscription, subscriptionDunningJobId(data), {
		replaceDelayed: true,
	});
	return enqueueSubscriptionDunning(queues, data, {
		delay: Math.max(0, at.getTime() - now().getTime()),
	});
};

export const scheduleDunningReminder = async (
	queues: InternalQueues,
	data: SubscriptionDunningReminderJobData,
	at: Date,
) => {
	if (onTestClock()) return null;
	const jobId = `email-dun-rem-${stripPrefix(data.invoice_id)}-${data.attempt}`;
	await releaseJobId(queues.subscription, jobId, { replaceDelayed: true });
	const jobData: SubscriptionJobData = { type: "dunning_reminder", data };
	return queues.subscription.add("subscription:dunning_reminder", jobData, {
		jobId,
		delay: Math.max(0, at.getTime() - now().getTime()),
	});
};

export const schedulePaymentStatusCheck = async (
	queues: InternalQueues,
	data: PaymentStatusCheckJobData,
	delayMs: number = 30_000,
) => {
	if (onTestClock()) return null;
	return enqueuePaymentStatusCheck(queues, data, { delay: delayMs });
};
