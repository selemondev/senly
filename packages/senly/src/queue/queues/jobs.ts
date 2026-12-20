import { randomUUID } from "node:crypto";

import { TestClocksDisabledError } from "@senly/errors";
import type { JobsOptions, Queue } from "bullmq";
import * as z from "zod";

import { currentClock, now, realClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import {
	NETWORK_CHECK_HEALTHY_EVERY_MS,
	RECEIPT_RECHECK_AFTER_MS,
} from "@/core/payments/observe/thresholds";
import { hashProviderPayload } from "@/core/providers/provider-events";
import type { WebhookDeliveryResponse } from "@/core/schemas";
import type {
	AttemptCheckJobData,
	AttemptExpireJobData,
	AttemptRemainderJobData,
	AttemptSendJobData,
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
	NetworkCheckJobData,
	ObserveJobData,
	PaymentCallbackJobData,
	PaymentInitiationJobData,
	PaymentJobData,
	PaymentStatusCheckJobData,
	PayoutCheckJobData,
	PayoutInitiationJobData,
	PayoutResultJobData,
	PayoutSendJobData,
	PayoutStatusCheckJobData,
	ReceiptRecheckJobData,
	ReceiptVerifyJobData,
	RefundCheckJobData,
	RefundInitiationJobData,
	RefundResultJobData,
	RefundReversalStatusCheckJobData,
	RefundSendJobData,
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
	if (!queue.getJobState || !queue.remove) return;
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
	_attempt: number,
) => {
	const jobId = refundSendJobId(data.refund_id);
	await releaseJobId(queues.payment, jobId, { replaceDelayed: false });
	return enqueueRefundSendJob(queues, { refund_id: data.refund_id });
};

export const refundReceiptLookupJobId = (
	refundId: string,
	lookupAttempt: number,
) => `refund-init-${refundId}-receipt-${lookupAttempt}`;

export const requeueRefundReceiptLookup = async (
	queues: InternalQueues,
	data: RefundInitiationJobData,
	_lookupAttempt: number,
) => {
	const jobId = refundSendJobId(data.refund_id);
	await releaseJobId(queues.payment, jobId, { replaceDelayed: false });
	return enqueueRefundSendJob(queues, { refund_id: data.refund_id });
};

export const wakeRefundReceiptLookup = async (
	queues: InternalQueues,
	data: RefundInitiationJobData,
	lookupAttempt: number,
) => {
	const parked =
		(await queues.payment.getJob(refundSendJobId(data.refund_id))) ??
		(await queues.payment.getJob(
			refundReceiptLookupJobId(data.refund_id, lookupAttempt),
		));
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
	const jobId = payoutSendJobId(data.payout_id);
	await releaseJobId(queues.payment, jobId, { replaceDelayed: false });
	return enqueuePayoutSendJob(queues, { payout_id: data.payout_id });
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

	return queues.email.add(`email:${data.type}`, data, {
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

const toJobSlug = (value: string): string =>
	value
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, "-")
		.replace(/^-+|-+$/g, "");

export const attemptSendJobId = (attemptId: string) =>
	`attempt-send-${toJobSlug(attemptId)}`;

export const attemptCheckJobId = (attemptId: string) =>
	`attempt-check-${toJobSlug(attemptId)}`;

export const attemptExpireJobId = (attemptId: string) =>
	`attempt-expire-${toJobSlug(attemptId)}`;

export const attemptRemainderJobId = (attemptId: string) =>
	`attempt-remainder-${toJobSlug(attemptId)}`;

export const receiptVerifyJobId = (receiptId: string) =>
	`receipt-verify-${toJobSlug(receiptId)}`;

export const receiptRecheckJobId = (receiptId: string) =>
	`receipt-recheck-${toJobSlug(receiptId)}`;

export const networkCheckJobId = (provider: string, slug: string) =>
	`network-check-${toJobSlug(provider)}-${toJobSlug(slug)}`;

export const observeJobId = (provider: string, stream: string) =>
	`observe-${toJobSlug(provider)}-${toJobSlug(stream)}`;

export const refundSendJobId = (refundId: string) =>
	`refund-send-${toJobSlug(refundId)}`;

export const refundCheckJobId = (refundId: string) =>
	`refund-check-${toJobSlug(refundId)}`;

export const payoutSendJobId = (payoutId: string) =>
	`payout-send-${toJobSlug(payoutId)}`;

export const payoutCheckJobId = (payoutId: string) =>
	`payout-check-${toJobSlug(payoutId)}`;

export const enqueueAttemptSendJob = async (
	queues: InternalQueues,
	data: AttemptSendJobData,
	opts?: JobsOptions,
) => {
	const jobData: PaymentJobData = { type: "attempt_send", data };
	return queues.payment.add("payment:attempt_send", jobData, {
		...opts,
		attempts: 1,
		jobId: attemptSendJobId(data.attempt_id),
	});
};

const carriedReferenceSchema = z.object({
	data: z.object({ provider_reference: z.string().min(1) }),
});

const carriedProviderReference = async (queue: Queue, jobId: string) => {
	if (!queue.getJob) return undefined;
	const job = await queue.getJob(jobId);
	return carriedReferenceSchema.safeParse(job?.data).data?.data
		.provider_reference;
};

export const enqueueAttemptCheckJob = async (
	queues: InternalQueues,
	data: AttemptCheckJobData,
	opts?: JobsOptions,
) => {
	const jobId = attemptCheckJobId(data.attempt_id);
	const providerReference =
		data.provider_reference ??
		(await carriedProviderReference(queues.payment, jobId));
	await releaseJobId(queues.payment, jobId, { replaceDelayed: true });
	const jobData: PaymentJobData = {
		type: "attempt_check",
		data:
			providerReference === undefined
				? data
				: { ...data, provider_reference: providerReference },
	};
	return queues.payment.add("payment:attempt_check", jobData, {
		jobId,
		...opts,
	});
};

export const scheduleAttemptCheckJob = async (
	queues: InternalQueues,
	data: AttemptCheckJobData,
	delayMs: number,
) => {
	if (onTestClock()) return null;
	return enqueueAttemptCheckJob(queues, data, {
		delay: Math.max(0, Math.trunc(delayMs)),
	});
};

export const scheduleAttemptExpireJob = async (
	queues: InternalQueues,
	data: AttemptExpireJobData,
	at: Date,
) => {
	if (onTestClock()) return null;
	const jobId = attemptExpireJobId(data.attempt_id);
	await releaseJobId(queues.payment, jobId, { replaceDelayed: true });
	const jobData: PaymentJobData = { type: "attempt_expire", data };
	return queues.payment.add("payment:attempt_expire", jobData, {
		jobId,
		delay: Math.max(0, at.getTime() - now().getTime()),
	});
};

export const enqueueAttemptRemainderJob = async (
	queues: InternalQueues,
	data: AttemptRemainderJobData,
	opts?: JobsOptions,
) => {
	const dedupeId = attemptRemainderJobId(data.attempt_id);
	const jobData: PaymentJobData = { type: "attempt_remainder", data };
	return queues.payment.add("payment:attempt_remainder", jobData, {
		...opts,
		jobId: `${dedupeId}-${randomUUID()}`,
		deduplication: {
			id: dedupeId,
			keepLastIfActive: true,
		},
	});
};

export const enqueueReceiptVerifyJob = async (
	queues: InternalQueues,
	data: ReceiptVerifyJobData,
	opts?: JobsOptions,
) => {
	const jobId = receiptVerifyJobId(data.receipt_id);
	await releaseJobId(queues.payment, jobId, { replaceDelayed: true });
	const jobData: PaymentJobData = { type: "receipt_verify", data };
	return queues.payment.add("payment:receipt_verify", jobData, {
		jobId,
		...opts,
	});
};

export const scheduleReceiptVerifyJob = async (
	queues: InternalQueues,
	data: ReceiptVerifyJobData,
	delayMs: number,
) => {
	if (onTestClock()) return null;
	return enqueueReceiptVerifyJob(queues, data, {
		delay: Math.max(0, Math.trunc(delayMs)),
	});
};

export const scheduleReceiptRecheckJob = async (
	queues: InternalQueues,
	data: ReceiptRecheckJobData,
	delayMs: number = RECEIPT_RECHECK_AFTER_MS,
) => {
	if (onTestClock()) return null;
	const jobId = receiptRecheckJobId(data.receipt_id);
	if (data.checks) {
		await releaseJobId(queues.payment, jobId, { replaceDelayed: true });
	} else {
		const state = await queues.payment.getJobState?.(jobId);
		if (state === "failed") await queues.payment.remove(jobId);
		else if (state && state !== "unknown") return null;
	}
	const jobData: PaymentJobData = { type: "receipt_recheck", data };
	return queues.payment.add("payment:receipt_recheck", jobData, {
		jobId,
		delay: Math.max(0, Math.trunc(delayMs)),
	});
};

export const upsertNetworkCheckScheduler = async (
	queues: InternalQueues,
	data: NetworkCheckJobData,
	everyMs: number = NETWORK_CHECK_HEALTHY_EVERY_MS,
) => {
	const id = networkCheckJobId(data.provider, data.slug);
	return queues.payment.upsertJobScheduler(
		id,
		{ every: Math.max(1_000, Math.trunc(everyMs)) },
		{
			name: id,
			data: { type: "network_check", data },
			opts: {
				removeOnComplete: true,
				removeOnFail: { count: 100 },
			},
		},
	);
};

export const enqueueNetworkCheckJob = async (
	queues: InternalQueues,
	data: NetworkCheckJobData,
	opts?: JobsOptions,
) => {
	const jobData: PaymentJobData = { type: "network_check", data };
	const id = networkCheckJobId(data.provider, data.slug);
	return queues.payment.add(`payment:${id}`, jobData, queuedOnce(id, opts));
};

export const enqueueObserveJob = async (
	queues: InternalQueues,
	data: ObserveJobData,
	opts?: JobsOptions,
) => {
	const jobData: PaymentJobData = { type: "observe", data };
	return queues.payment.add(
		`payment:observe:${toJobSlug(data.provider)}:${toJobSlug(data.stream)}`,
		jobData,
		queuedOnce(observeJobId(data.provider, data.stream), opts),
	);
};

export const enqueueRefundSendJob = async (
	queues: InternalQueues,
	data: RefundSendJobData,
	opts?: JobsOptions,
) => {
	const jobId = refundSendJobId(data.refund_id);
	await releaseJobId(queues.payment, jobId, { replaceDelayed: false });
	const jobData: PaymentJobData = { type: "refund_send", data };
	return queues.payment.add("payment:refund_send", jobData, {
		...opts,
		attempts: 1,
		jobId,
	});
};

export const enqueueRefundCheckJob = async (
	queues: InternalQueues,
	data: RefundCheckJobData,
	opts?: JobsOptions,
) => {
	const jobId = refundCheckJobId(data.refund_id);
	await releaseJobId(queues.payment, jobId, { replaceDelayed: true });
	const jobData: PaymentJobData = { type: "refund_check", data };
	return queues.payment.add("payment:refund_check", jobData, {
		jobId,
		...opts,
	});
};

export const scheduleRefundCheckJob = async (
	queues: InternalQueues,
	data: RefundCheckJobData,
	delayMs: number,
) => {
	if (onTestClock()) return null;
	return enqueueRefundCheckJob(queues, data, {
		delay: Math.max(0, Math.trunc(delayMs)),
	});
};

export const enqueuePayoutSendJob = async (
	queues: InternalQueues,
	data: PayoutSendJobData,
	opts?: JobsOptions,
) => {
	const jobData: PaymentJobData = { type: "payout_send", data };
	return queues.payment.add("payment:payout_send", jobData, {
		...opts,
		attempts: 1,
		jobId: payoutSendJobId(data.payout_id),
	});
};

export const enqueuePayoutCheckJob = async (
	queues: InternalQueues,
	data: PayoutCheckJobData,
	opts?: JobsOptions,
) => {
	const jobId = payoutCheckJobId(data.payout_id);
	await releaseJobId(queues.payment, jobId, { replaceDelayed: true });
	const jobData: PaymentJobData = { type: "payout_check", data };
	return queues.payment.add("payment:payout_check", jobData, {
		jobId,
		...opts,
	});
};

export const schedulePayoutCheckJob = async (
	queues: InternalQueues,
	data: PayoutCheckJobData,
	delayMs: number,
) => {
	if (onTestClock()) return null;
	return enqueuePayoutCheckJob(queues, data, {
		delay: Math.max(0, Math.trunc(delayMs)),
	});
};
