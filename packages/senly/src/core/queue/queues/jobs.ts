import type { JobsOptions } from "bullmq";
import type {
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
	SubscriptionPauseResumeJobData,
	SubscriptionRenewalJobData,
	SubscriptionTrialEndJobData,
	WebhookDeliveryJobData,
	WebhookJobData,
} from "@/core/types/queues.interface";

/**
 * Refactor notes:
 * - Reduced one trivial scheduling wrapper to the minimal equivalent form.
 */
export const enqueueWebhookDelivery = async (
	queues: InternalQueues,
	data: WebhookDeliveryJobData,
	opts?: JobsOptions,
) => {
	const jobData: WebhookJobData = { type: "delivery", data };

	return queues.webhook.add(`webhook:deliver:${data.event_id}`, jobData, {
		// Deduplicate by delivery_id — same delivery never enqueued twice
		jobId: `wh-${data.delivery_id}`,
		...opts,
	});
};

export const enqueueWebhookReconciliation = async (
	queues: InternalQueues,
	opts?: JobsOptions,
) => {
	const jobData: WebhookJobData = { type: "reconcile_pending" };

	return queues.webhook.add("webhook:reconcile", jobData, {
		jobId: "webhook-reconcile",
		...opts,
	});
};

export const enqueuePaymentInitiation = async (
	queues: InternalQueues,
	data: PaymentInitiationJobData,
	opts?: JobsOptions,
) => {
	const jobData: PaymentJobData = { type: "payment_initiation", data };
	return queues.payment.add(`payment:initiate:${data.provider}`, jobData, {
		jobId: `pay-init-${data.payment_intent_id}`,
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
		// BullMQ/Redis jobId dedupe is best-effort duplicate-work reduction only.
		// Durable replay protection remains provider_event_records plus guarded DB
		// payment state transitions in the worker.
		jobId: `cb-${data.provider_event_id}`,
		// Callbacks should be processed with high priority
		priority: 1,
		...opts,
	});
};

export const enqueuePaymentStatusCheck = async (
	queues: InternalQueues,
	data: PaymentStatusCheckJobData,
	opts?: JobsOptions,
) => {
	const jobData: PaymentJobData = { type: "status_check", data };
	return queues.payment.add(`payment:status_check:${data.provider}`, jobData, {
		jobId: `sc-${data.payment_intent_id}:${Date.now()}`,
		...opts,
	});
};

export const enqueueRefundInitiation = async (
	queues: InternalQueues,
	data: RefundInitiationJobData,
	opts?: JobsOptions,
) => {
	const jobData: PaymentJobData = { type: "refund_initiation", data };
	return queues.payment.add(`refund:initiate:${data.provider}`, jobData, {
		jobId: `refund-init-${data.refund_id}`,
		...opts,
	});
};

export const enqueueRefundResult = async (
	queues: InternalQueues,
	data: RefundResultJobData,
	opts?: JobsOptions,
) => {
	const jobData: PaymentJobData = { type: "refund_result", data };
	return queues.payment.add(`refund:result:${data.provider}`, jobData, {
		// Durable replay protection is provider_event_records + guarded CAS in the
		// worker; this jobId only reduces best-effort duplicate work.
		jobId: `refund-result-${data.provider_event_id}`,
		priority: 1,
		...opts,
	});
};

export const enqueueInvoiceFinalize = async (
	queues: InternalQueues,
	data: InvoiceFinalizeJobData,
	opts?: JobsOptions,
) => {
	const jobData: InvoiceJobData = { type: "finalize", data };
	return queues.invoice.add("invoice:finalize", jobData, {
		jobId: `inv-fin-${data.invoice_id}`,
		...opts,
	});
};

export const enqueueInvoiceAutoCharge = async (
	queues: InternalQueues,
	data: InvoiceAutoChargeJobData,
	opts?: JobsOptions,
) => {
	const jobData: InvoiceJobData = { type: "auto_charge", data };
	return queues.invoice.add("invoice:auto_charge", jobData, {
		jobId: `inv-ac-${data.invoice_id}`,
		...opts,
	});
};

export const enqueueInvoiceVoid = async (
	queues: InternalQueues,
	data: InvoiceVoidJobData,
	opts?: JobsOptions,
) => {
	const jobData: InvoiceJobData = { type: "void", data };
	return queues.invoice.add("invoice:void", jobData, {
		jobId: `inv-void-${data.invoice_id}`,
		...opts,
	});
};

export const enqueueSubscriptionRenewal = async (
	queues: InternalQueues,
	data: SubscriptionRenewalJobData,
	opts?: JobsOptions,
) => {
	const jobData: SubscriptionJobData = { type: "renewal", data };
	return queues.subscription.add("subscription:renewal", jobData, {
		// Scoped to the billing period: a lingering completed job from the last
		// period must not block the next period's renewal.
		jobId: `sub-renew-${data.subscription_id}-${data.period_end}`,
		...opts,
	});
};

export const enqueueSubscriptionTrialEnd = async (
	queues: InternalQueues,
	data: SubscriptionTrialEndJobData,
	opts?: JobsOptions,
) => {
	const jobData: SubscriptionJobData = { type: "trial_end", data };
	return queues.subscription.add("subscription:trial_end", jobData, {
		jobId: `sub-trial-${data.subscription_id}`,
		...opts,
	});
};

export const enqueueSubscriptionDunning = async (
	queues: InternalQueues,
	data: SubscriptionDunningJobData,
	opts?: JobsOptions,
) => {
	const jobData: SubscriptionJobData = { type: "dunning", data };
	return queues.subscription.add("subscription:dunning", jobData, {
		jobId: `sub-dun-${data.subscription_id}:${data.attempt}`,
		...opts,
	});
};

export const enqueueSubscriptionCancel = async (
	queues: InternalQueues,
	data: SubscriptionCancelJobData,
	opts?: JobsOptions,
) => {
	const jobData: SubscriptionJobData = { type: "cancel", data };
	return queues.subscription.add("subscription:cancel", jobData, {
		jobId: `sub-cancel-${data.subscription_id}`,
		...opts,
	});
};

export const enqueueSubscriptionPause = async (
	queues: InternalQueues,
	data: SubscriptionPauseResumeJobData,
	opts?: JobsOptions,
) => {
	const jobData: SubscriptionJobData = { type: "pause", data };
	return queues.subscription.add("subscription:pause", jobData, {
		jobId: `sub-pause-${data.subscription_id}`,
		...opts,
	});
};

export const enqueueSubscriptionResume = async (
	queues: InternalQueues,
	data: SubscriptionPauseResumeJobData,
	opts?: JobsOptions,
) => {
	const jobData: SubscriptionJobData = { type: "resume", data };
	return queues.subscription.add("subscription:resume", jobData, {
		jobId: `sub-resume-${data.subscription_id}`,
		...opts,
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
		jobId: `email-${data.type}:${data.customer_id}:${Date.now()}`,
		...opts,
	});
};

/**
 * Schedule a subscription renewal at a specific date.
 * Used when creating a subscription to schedule the first renewal
 * at period_end or trial_end.
 */
export const scheduleSubscriptionRenewal = async (
	queues: InternalQueues,
	data: SubscriptionRenewalJobData,
	renewAt: Date,
) => {
	const delay = Math.max(0, renewAt.getTime() - Date.now());
	return enqueueSubscriptionRenewal(queues, data, { delay });
};

/**
 * Schedule a trial end job at the trial_end date.
 * Creates the first invoice and transitions to active/past_due.
 */
export const scheduleSubscriptionTrialEnd = async (
	queues: InternalQueues,
	data: SubscriptionTrialEndJobData,
	trialEnd: Date,
) => {
	const delay = Math.max(0, trialEnd.getTime() - Date.now());
	return enqueueSubscriptionTrialEnd(queues, data, { delay });
};

/**
 * Schedule the next dunning attempt with exponential backoff.
 * Dunning intervals: attempt 1 → 1 day, 2 → 3 days, 3 → 5 days, 4 → 7 days
 */
export const scheduleNextDunningAttempt = async (
	queues: InternalQueues,
	data: SubscriptionDunningJobData,
) => {
	const dunningDelays = [
		1 * 24 * 60 * 60 * 1000, // 1 day
		3 * 24 * 60 * 60 * 1000, // 3 days
		5 * 24 * 60 * 60 * 1000, // 5 days
		7 * 24 * 60 * 60 * 1000, // 7 days
	];

	const delay =
		dunningDelays[Math.min(data.attempt - 1, dunningDelays.length - 1)];

	return enqueueSubscriptionDunning(queues, data, { delay });
};

/**
 * Schedule a payment status check after a delay.
 * Used to poll the provider if we haven't received a callback
 * within the expected timeframe.
 */
export const schedulePaymentStatusCheck = async (
	queues: InternalQueues,
	data: PaymentStatusCheckJobData,
	delayMs: number = 30_000,
) => enqueuePaymentStatusCheck(queues, data, { delay: delayMs });

/**
 * Schedule a trial ending reminder email N days before trial ends.
 */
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
	const delay = Math.max(0, sendAt.getTime() - Date.now());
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
