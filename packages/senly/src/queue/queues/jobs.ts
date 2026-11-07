import { randomUUID } from "node:crypto";

import { TestClocksDisabledError } from "@senly/errors";
import type { JobsOptions } from "bullmq";

import { currentClock, now, realClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import { hashProviderPayload } from "@/core/providers/provider-events";
import type { WebhookDeliveryResponse } from "@/core/schemas";
import type {
	C2BConfirmationVerificationJobData,
	C2BTransactionStatusVerificationJobData,
	EmailJobData,
	InternalQueues,
	InvoiceAutoChargeJobData,
	InvoiceFinalizeJobData,
	InvoiceJobData,
	InvoiceVoidJobData,
	PaymentCallbackJobData,
	PaymentInitiationJobData,
	PaymentJobData,
	PaymentStatusCheckJobData,
	RefundInitiationJobData,
	RefundResultJobData,
	SubscriptionCancelJobData,
	SubscriptionDunningJobData,
	SubscriptionJobData,
	SubscriptionIncompleteExpiryJobData,
	SubscriptionPauseResumeJobData,
	SubscriptionRenewalJobData,
	SubscriptionTrialEndJobData,
	TestClockAdvanceJobData,
	TestClockJobData,
	WebhookDeliveryJobData,
	WebhookJobData,
} from "@/core/types/queues.interface";

const queuedOnce = (id: string, opts?: JobsOptions): JobsOptions =>
	opts?.jobId === undefined ? { deduplication: { id }, ...opts } : { ...opts };

export const enqueueWebhookDelivery = async (
	queues: InternalQueues,
	data: WebhookDeliveryJobData,
	opts?: JobsOptions,
) => {
	const jobData: WebhookJobData = { type: "delivery", data };

	return queues.webhook.add(`webhook:deliver:${data.event_id}`, jobData, {
		jobId: `wh-${data.delivery_id}`,
		...opts,
	});
};

export const webhookDeliveryJobData = (
	delivery: WebhookDeliveryResponse,
	fallbackApiVersion: string,
): WebhookDeliveryJobData => ({
	delivery_id: delivery.id,
	endpoint_id: stripPrefix(delivery.endpoint_id),
	event_id: stripPrefix(delivery.event_id),
	url: delivery.url,
	payload: delivery.payload,
	event_type: delivery.payload.type as WebhookDeliveryJobData["event_type"],
	api_version:
		(delivery.payload.api_version as string | undefined) ?? fallbackApiVersion,
	trigger: delivery.trigger,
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
		jobId: `c2b-status-verify-${data.transaction_id}-${data.attempt}`,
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

export const enqueueSubscriptionDunning = async (
	queues: InternalQueues,
	data: SubscriptionDunningJobData,
	opts?: JobsOptions,
) => {
	const jobData: SubscriptionJobData = { type: "dunning", data };
	return queues.subscription.add("subscription:dunning", jobData, {
		jobId: `sub-dun-${stripPrefix(data.subscription_id)}-${stripPrefix(data.invoice_id)}-${data.attempt}`,
		...opts,
	});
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

export const DUNNING_MAX_ATTEMPTS = 4;

const DUNNING_RETRY_DELAYS_MS = [1, 3, 5, 7].map(
	(days) => days * 24 * 60 * 60 * 1000,
);

export const dunningDelayAfterAttempt = (attempt: number) =>
	DUNNING_RETRY_DELAYS_MS[
		Math.min(Math.max(attempt, 1), DUNNING_RETRY_DELAYS_MS.length) - 1
	]!;

export const scheduleNextDunningAttempt = async (
	queues: InternalQueues,
	data: SubscriptionDunningJobData,
) => {
	if (onTestClock()) return null;
	return enqueueSubscriptionDunning(queues, data, {
		delay: dunningDelayAfterAttempt(data.attempt - 1),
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

export const scheduleTrialEndingEmail = async (
	queues: InternalQueues,
	data: {
		to: string;
		customer_id: string;
		trial_end: string;
		subscription_id: string;
	},
	sendAt: Date,
) => {
	if (onTestClock()) return null;
	const delay = Math.max(0, sendAt.getTime() - now().getTime());
	return enqueueEmail(
		queues,
		{
			type: "subscription.trial_ending",
			to: data.to,
			customer_id: data.customer_id,
			data: {
				trial_end: data.trial_end,
				subscription_id: data.subscription_id,
			},
		},
		{ delay },
	);
};
