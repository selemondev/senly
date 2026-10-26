import { randomUUID } from "node:crypto";

import { TestClocksDisabledError } from "@senly/errors";
import type { JobsOptions } from "bullmq";

import { currentClock, now, realClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import type {
	C2BConfirmationVerificationJobData,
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
	TestClockAdvanceJobData,
	TestClockJobData,
	WebhookDeliveryJobData,
	WebhookJobData,
} from "@/core/types/queues.interface";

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
		// jobId dedupe only reduces duplicate work; provider_event_records and guarded transitions stop replays.
		jobId: `cb-${data.provider_event_id}`,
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
		// BullMQ rejects a custom id with one colon (it reserves `a:b:c` for repeatable jobs).
		jobId: `sc-${data.payment_intent_id}-${realClock.now().getTime()}`,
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
		// jobId dedupe only reduces duplicate work; provider_event_records and guarded CAS stop replays.
		jobId: `refund-result-${data.provider_event_id}`,
		priority: 1,
		...opts,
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
		// One job per TransID and attempt; BullMQ rejects a custom id with one colon.
		jobId: `c2b-verify-${data.transaction_id}-${data.attempt}`,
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
		// Scoped to the period so a lingering completed job cannot block the next renewal. Unix seconds,
		// not the ISO string: BullMQ rejects custom ids with colons.
		jobId: `sub-renew-${data.subscription_id}-${Math.floor(Date.parse(data.period_end) / 1000)}`,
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

/** One attempt: a failed advance is recorded on the clock (`FAILED`) and resumed by advancing again. */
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

// Under a test clock the advance's due-event finder runs this work from the rows' own dates; a
// wall-time delayed job would fire on real time and bill the clocked customer a second time.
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

/** In case the callback never arrives. */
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
