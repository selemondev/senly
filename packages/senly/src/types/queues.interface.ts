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

// Payload-less `*_check` / `status_poll` variants below are the scheduled
// sweeps registered in `core/queue/scheduler.ts`: each run selects due rows
// and enqueues per-row jobs whose jobIds provide the dedupe.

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
	/** M-Pesa TransactionID of the reversal, when the provider supplies it. */
	provider_transaction_id?: string;
	raw_callback: Record<string, unknown>;
}

export type PaymentJobData =
	| { type: "payment_initiation"; data: PaymentInitiationJobData }
	| { type: "callback"; data: PaymentCallbackJobData }
	| { type: "status_check"; data: PaymentStatusCheckJobData }
	| { type: "status_poll" }
	| { type: "refund_status_sweep" }
	| { type: "pull_recovery_sweep" }
	| { type: "ledger_conservation_check" }
	| { type: "refund_initiation"; data: RefundInitiationJobData }
	| { type: "refund_result"; data: RefundResultJobData };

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
	/**
	 * ISO timestamp of the period this renewal closes (the subscription's
	 * `current_period_end` at enqueue time). Part of the jobId so each billing
	 * period gets its own dedupe key — a lingering completed job from the last
	 * period never blocks the next one.
	 */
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

export type SubscriptionJobData =
	| { type: "renewal"; data: SubscriptionRenewalJobData }
	| { type: "trial_end"; data: SubscriptionTrialEndJobData }
	| { type: "dunning"; data: SubscriptionDunningJobData }
	| { type: "cancel"; data: SubscriptionCancelJobData }
	| { type: "pause"; data: SubscriptionPauseResumeJobData }
	| { type: "resume"; data: SubscriptionPauseResumeJobData }
	| { type: "renewal_check" }
	| { type: "trial_end_check" }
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
				// Hosted pay-link (`/pay/:token`) and due date accompany SEND_INVOICE
				// arrears invoices. Optional because CHARGE_AUTOMATICALLY invoices have
				// no customer-entered payment and other enqueue sites may omit them.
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
				// Which dunning nudge this is; tunes subject/copy. Dunning sweep
				// (workstream 5) picks the stage relative to the invoice due date.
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
				// Magic link to the hosted `/benefits/:token` portal where the customer
				// collects everything they were granted. The token IS the capability.
				portal_link: string;
			};
	  };

export interface InternalQueues {
	webhook: Queue;
	payment: Queue;
	invoice: Queue;
	subscription: Queue;
	email?: Queue;
}

export interface ConnectionConfig {
	connection: ConnectionOptions;
	prefix?: string;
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
}

export interface WorkerMechanicOpts {
	concurrency: number;
	limiter: { max: number; duration: number };
}

export interface QueueMechanicOpts {
	attempts: number;
	/**
	 * BullMQ backoff type. "custom" delegates to the owning worker's
	 * settings.backoffStrategy. Defaults to "exponential".
	 */
	backoffType?: "exponential" | "fixed" | "custom";
	backoffDelay: number;
	jitter: number;
}
