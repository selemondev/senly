import type { PaymentProvider } from "@senly/shared";
import type { ConnectionOptions, Queue } from "bullmq";

import type { EventType } from "../schemas";

export interface WebhookDeliveryJobData {
	delivery_id: string;
	endpoint_id: string;
	event_id: string;
	event_type: EventType;
	url: string;
	payload: Record<string, unknown>;
	api_version: string;
	trigger: "SYSTEM" | "MANUAL" | "RETRY";
}

export type WebhookJobData =
	| { type: "delivery"; data: WebhookDeliveryJobData }
	| { type: "reconcile_pending" };

// Payload-less `*_check` / `status_poll` jobs are scheduled sweeps; the per-row jobs they enqueue dedupe on jobId.

export interface PaymentInitiationJobData {
	payment_intent_id: string;
	provider: PaymentProvider;
	provider_account_id: string;
	phone_number: string;
	amount: number;
	currency: string;
	description?: string;
	account_reference?: string;
}

export interface PaymentCallbackJobData {
	provider: PaymentProvider;
	provider_account_id: string;
	payment_intent_id: string;
	provider_transaction_id: string;
	provider_event_id: string;
	provider_event_payload_hash: string;
	merchant_request_id?: string;
	provider_receipt_number?: string;
	amount?: number;
	phone_number?: string;
	transaction_date?: string;
	result_code: number;
	result_description: string;
	raw_callback: Record<string, unknown>;
	/** Set for unsigned HTTP callbacks: the worker confirms the outcome with an STK Push Query before settling. */
	verify_with_provider?: boolean;
	/** How many times the STK query left this callback unconfirmed and it was re-queued. */
	verification_attempt?: number;
}

export interface PaymentStatusCheckJobData {
	payment_intent_id: string;
	provider: PaymentProvider;
	provider_account_id: string;
	provider_transaction_id: string;
	attempt: number;
	max_attempts: number;
}

export interface RefundInitiationJobData {
	refund_id: string;
	provider: PaymentProvider;
	provider_account_id: string;
}

export interface RefundResultJobData {
	refund_id: string;
	provider: PaymentProvider;
	provider_account_id: string;
	provider_event_id: string;
	provider_event_payload_hash: string;
	/** Reversal Daraja result code: 0 = success, nonzero = failure. */
	result_code: number;
	result_description: string;
	provider_transaction_id?: string;
	raw_callback: Record<string, unknown>;
}

/** The unsigned C2B confirmation's claims, settled only once Pull lists the same TransID. */
export interface C2BConfirmationVerificationJobData {
	transaction_id: string;
	/** Daraja `TransTime`, `YYYYMMDDHHmmss` in Nairobi time. */
	transaction_time: string;
	/** Minor units. */
	amount: number;
	business_short_code: string;
	bill_ref_number: string;
	/** 0 for the first check; each retry adds one. */
	attempt: number;
}

export type PaymentJobData =
	| { type: "payment_initiation"; data: PaymentInitiationJobData }
	| { type: "callback"; data: PaymentCallbackJobData }
	| { type: "status_check"; data: PaymentStatusCheckJobData }
	| { type: "status_poll" }
	| { type: "refund_status_sweep" }
	| { type: "pull_recovery_sweep" }
	| { type: "ledger_conservation_check" }
	| { type: "checkout_session_expiry_sweep" }
	| { type: "refund_initiation"; data: RefundInitiationJobData }
	| { type: "refund_result"; data: RefundResultJobData }
	| {
			type: "c2b_confirmation_verification";
			data: C2BConfirmationVerificationJobData;
	  };

export interface InvoiceFinalizeJobData {
	invoice_id: string;
}

export interface InvoiceAutoChargeJobData {
	invoice_id: string;
	payment_intent_id?: string;
}

export interface InvoiceVoidJobData {
	invoice_id: string;
	reason?: string;
}

export type InvoiceJobData =
	| { type: "finalize"; data: InvoiceFinalizeJobData }
	| { type: "auto_charge"; data: InvoiceAutoChargeJobData }
	| { type: "void"; data: InvoiceVoidJobData }
	| { type: "auto_finalize_check" }
	| { type: "invoice_dunning_sweep" };

export interface SubscriptionRenewalJobData {
	subscription_id: string;
	/** ISO end of the period this renewal closes; part of the jobId so each period dedupes separately. */
	period_end: string;
}

export interface SubscriptionTrialEndJobData {
	subscription_id: string;
}

export interface SubscriptionDunningJobData {
	subscription_id: string;
	invoice_id: string;
	attempt: number;
	max_attempts: number;
}

export interface SubscriptionCancelJobData {
	subscription_id: string;
	reason: string;
	cancel_at_period_end: boolean;
}

export interface SubscriptionPauseResumeJobData {
	subscription_id: string;
}

export interface TestClockAdvanceJobData {
	test_clock_id: string;
}

export type TestClockJobData = {
	type: "test_clock_advance";
	data: TestClockAdvanceJobData;
};

export type SubscriptionJobData =
	| { type: "renewal"; data: SubscriptionRenewalJobData }
	| { type: "trial_end"; data: SubscriptionTrialEndJobData }
	| { type: "dunning"; data: SubscriptionDunningJobData }
	| { type: "cancel"; data: SubscriptionCancelJobData }
	| { type: "pause"; data: SubscriptionPauseResumeJobData }
	| { type: "resume"; data: SubscriptionPauseResumeJobData }
	| { type: "renewal_check" }
	| { type: "trial_end_check" }
	| { type: "resume_check" }
	| { type: "dunning_check" }
	| { type: "benefit_fulfillment_sweep" };

export type EmailJobData =
	| {
			type: "invoice.finalized";
			to: string;
			customer_id: string;
			data: {
				invoice_id: string;
				invoice_number: string;
				amount_due: number;
				// Sent with SEND_INVOICE arrears invoices; CHARGE_AUTOMATICALLY invoices have no customer payment step.
				payment_link?: string;
				due_date?: number;
			};
	  }
	| {
			type: "invoice.reminder";
			to: string;
			customer_id: string;
			data: {
				invoice_id: string;
				invoice_number: string;
				amount_due: number;
				payment_link: string;
				due_date: number;
				stage: "upcoming" | "due" | "overdue";
			};
	  }
	| {
			type: "invoice.paid";
			to: string;
			customer_id: string;
			data: {
				invoice_id: string;
				invoice_number: string;
				amount_paid: number;
			};
	  }
	| {
			type: "invoice.payment_failed";
			to: string;
			customer_id: string;
			data: {
				subscription_id: string;
				invoice_id: string;
				attempt: number;
				max_attempts: number;
			};
	  }
	| {
			type: "invoice.upcoming";
			to: string;
			customer_id: string;
			data: {
				invoice_id: string;
				due_date: number;
			};
	  }
	| {
			type: "subscription.trial_ending";
			to: string;
			customer_id: string;
			data: {
				subscription_id: string;
				invoice_id?: string;
				trial_end?: string;
			};
	  }
	| {
			type: "subscription.canceled";
			to: string;
			customer_id: string;
			data: {
				subscription_id: string;
				reason?: string;
			};
	  }
	| {
			type: "benefits.ready";
			to: string;
			customer_id: string;
			data: {
				// Magic link to the hosted `/benefits/:token` portal; the token is the capability.
				portal_link: string;
			};
	  };

export interface InternalQueues {
	webhook: Queue;
	payment: Queue;
	invoice: Queue;
	subscription: Queue;
	/** Present only with `email: true`. */
	email?: Queue;
	/** Present only with `testClocks: true`. */
	testClock?: Queue;
}

export interface ConnectionConfig {
	connection: ConnectionOptions;
	prefix?: string;
	/** Also creates the test clock advance queue. */
	testClocks?: boolean;
	/** Also creates the email delivery queue; without it every email job is dropped. */
	email?: boolean;
}

export interface QueueRetentionConfig {
	ttl: { completed: number; failed: number };
	max: { completed: number; failed: number };
}

export interface SenlyQueueOptions {
	webhook?: QueueRetentionConfig;
	payment?: QueueRetentionConfig;
	invoice?: QueueRetentionConfig;
	subscription?: QueueRetentionConfig;
	email?: QueueRetentionConfig;
	testClock?: QueueRetentionConfig;
}

export interface WorkerMechanicOpts {
	concurrency: number;
	limiter: { max: number; duration: number };
}

export interface QueueMechanicOpts {
	attempts: number;
	/** BullMQ backoff type; "custom" uses the worker's `settings.backoffStrategy`. Defaults to "exponential". */
	backoffType?: "exponential" | "fixed" | "custom";
	backoffDelay: number;
	jitter: number;
}
