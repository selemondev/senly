import type { CreditNoteReason, Currency } from "@senly/shared";
import type { ConnectionOptions, Queue } from "bullmq";

import type { AttemptFlow } from "../payments/contract";
import type { SettleCheckCounts } from "../payments/settle-check";
import type { ProtectedC2BConfirmation } from "../providers/daraja/status-query";
import type { RetryClass } from "../subscriptions/retry-policy";

export interface WebhookDeliveryJobData {
	delivery_id: string;
	endpoint_id: string;
}

export type WebhookJobData =
	| { type: "delivery"; data: WebhookDeliveryJobData }
	| { type: "reconcile_pending" };

export interface PaymentInitiationJobData {
	explicit_confirmation?: boolean;
	payment_intent_id: string;
	provider: string;
	provider_account_id: string;
	amount: number;
	currency: string;
	description?: string;
	initiation_attempt?: string;
}

export interface PaymentCallbackJobData {
	provider: string;
	provider_account_id: string;
	payment_intent_id: string;
	provider_transaction_id: string;
	provider_event_id: string;
	provider_event_payload_hash: string;
	merchant_request_id?: string;
	provider_receipt_number?: string;
	amount?: number;
	phone_mismatch?: boolean;
	transaction_date?: string;
	result_code: number | string;
	result_description: string;
	verify_with_provider?: boolean;
	verification_attempt?: number;
	verification_started_at?: number;
	receipt_verified?: boolean;
	provider_callback_id?: string;
}

export interface PaymentStatusCheckJobData {
	payment_intent_id: string;
	provider: string;
	provider_account_id: string;
	provider_transaction_id: string;
	attempt: number;
	max_attempts: number;
	merchant_request_id?: string;
	initiation_attempt?: string;
	phone_number?: string;
}

export interface RefundInitiationJobData {
	refund_id: string;
	provider: string;
	provider_account_id: string;
}

export interface RefundResultJobData {
	refund_id: string;
	provider: string;
	provider_account_id: string;
	provider_event_id: string;
	provider_event_payload_hash: string;
	result_code: number | string;
	result_description: string;
	provider_transaction_id?: string;
	reversed_amount?: number;
	retired_attempt?: boolean;
	retired_originator_conversation_id?: string;
	retired_reversal_amount?: number;
	provider_callback_id?: string;
}

export interface RefundReversalStatusCheckJobData {
	refund_id: string;
}

export interface PayoutInitiationJobData {
	payout_id: string;
	provider: string;
	provider_account_id: string;
}

export interface PayoutResultJobData {
	payout_id: string;
	provider: string;
	provider_account_id: string;
	provider_event_id: string;
	provider_event_payload_hash: string;
	source: "result" | "status";
	result_code: number | string;
	result_description: string;
	provider_transaction_id?: string;
	paid_amount?: number;
	receiver_party_public_name?: string;
	utility_account_funds?: number;
	working_account_funds?: number;
	charges_paid_account_funds?: number;
	completed_at?: number;
	provider_callback_id?: string;
}

export interface PayoutStatusCheckJobData {
	payout_id: string;
}

export interface C2BConfirmationVerificationJobData {
	transaction_id: string;
	transaction_time: string;
	amount: number;
	business_short_code: string;
	bill_ref_number: string;
	attempt: number;
	provider_callback_id?: string;
}

export interface C2BTransactionStatusVerificationJobData {
	transaction_id: string;
	attempt: number;
	confirmation: ProtectedC2BConfirmation;
	provider_callback_id?: string;
	checks?: SettleCheckCounts;
	retry?: boolean;
}

export interface C2BHeldConfirmationJobData {
	transaction_id: string;
	confirmation: ProtectedC2BConfirmation;
	provider_callback_id?: string;
}

export interface StkReceiptVerificationJobData {
	callback: PaymentCallbackJobData;
	attempt: number;
}

export interface StkPromptChargeCheckJobData {
	payment_intent_id: string;
	checkout_request_id: string;
	provider_account_id: string;
	attempt: number;
	provider_confirmed_paid?: boolean;
	stk_query_retries?: number;
}

export interface AttemptSendJobData {
	explicit_confirmation?: boolean;
	attempt_id: string;
	payment_intent_id?: string;
	network?: string;
}

export interface AttemptCheckJobData {
	attempt_id: string;
	attempt?: number;
	network?: string;
	provider_reference?: string;
}

export interface AttemptExpireJobData {
	attempt_id: string;
	network?: string;
}

export interface AttemptRemainderJobData {
	attempt_id: string;
	network?: string;
}

export interface ReceiptVerifyJobData {
	receipt_id: string;
	attempt?: number;
	flow?: AttemptFlow;
	network?: string;
	callback?: PaymentCallbackJobData;
	checks?: SettleCheckCounts;
	retry?: boolean;
}

export interface ReceiptRecheckJobData {
	receipt_id: string;
	network?: string;
	checks?: SettleCheckCounts;
}

export interface NetworkCheckJobData {
	provider: string;
	network: string;
	slug: string;
	x402_checks?: SettleCheckCounts;
	x402_origin?: string | null;
}

export interface ObserveJobData {
	provider: string;
	stream: string;
	network?: string;
}

export interface RefundSendJobData {
	refund_id: string;
	network?: string;
}

export interface RefundCheckJobData {
	refund_id: string;
	attempt?: number;
	network?: string;
}

export interface PayoutSendJobData {
	payout_id: string;
	network?: string;
}

export interface PayoutCheckJobData {
	payout_id: string;
	attempt?: number;
	network?: string;
}

export type PaymentJobData =
	| { type: "attempt_send"; data: AttemptSendJobData }
	| { type: "attempt_check"; data: AttemptCheckJobData }
	| { type: "attempt_expire"; data: AttemptExpireJobData }
	| { type: "attempt_remainder"; data: AttemptRemainderJobData }
	| { type: "attempt_sweep" }
	| { type: "x402_lapsed_sweep" }
	| { type: "receipt_verify"; data: ReceiptVerifyJobData }
	| { type: "receipt_recheck"; data: ReceiptRecheckJobData }
	| { type: "network_check"; data: NetworkCheckJobData }
	| { type: "observe"; data: ObserveJobData }
	| { type: "refund_send"; data: RefundSendJobData }
	| { type: "refund_check"; data: RefundCheckJobData }
	| { type: "payout_send"; data: PayoutSendJobData }
	| { type: "payout_check"; data: PayoutCheckJobData }
	| { type: "payment_initiation"; data: PaymentInitiationJobData }
	| { type: "callback"; data: PaymentCallbackJobData }
	| { type: "status_check"; data: PaymentStatusCheckJobData }
	| { type: "status_poll" }
	| { type: "refund_status_sweep" }
	| { type: "payout_status_sweep" }
	| { type: "pull_recovery_sweep" }
	| { type: "ledger_conservation_check" }
	| { type: "revenue_recognition_sweep" }
	| { type: "checkout_session_expiry_sweep" }
	| { type: "agent_order_approval_expiry_sweep" }
	| { type: "idempotency_record_purge" }
	| { type: "retention_purge" }
	| { type: "refund_initiation"; data: RefundInitiationJobData }
	| { type: "refund_result"; data: RefundResultJobData }
	| { type: "payout_initiation"; data: PayoutInitiationJobData }
	| { type: "payout_result"; data: PayoutResultJobData }
	| { type: "payout_status_check"; data: PayoutStatusCheckJobData }
	| {
			type: "refund_reversal_status_check";
			data: RefundReversalStatusCheckJobData;
	  }
	| {
			type: "c2b_confirmation_verification";
			data: C2BConfirmationVerificationJobData;
	  }
	| {
			type: "c2b_transaction_status_verification";
			data: C2BTransactionStatusVerificationJobData;
	  }
	| {
			type: "c2b_held_confirmation";
			data: C2BHeldConfirmationJobData;
	  }
	| {
			type: "stk_receipt_verification";
			data: StkReceiptVerificationJobData;
	  }
	| {
			type: "stk_prompt_charge_check";
			data: StkPromptChargeCheckJobData;
	  };

export interface InvoiceFinalizeJobData {
	invoice_id: string;
}

export interface InvoiceAutoChargeJobData {
	recovery_event_id?: string;
	held_charge_key?: string;
	invoice_id: string;
	payment_intent_id?: string;
	dunning_attempt?: number;
	payment_method_changed?: boolean;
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

export interface SubscriptionDunningReminderJobData {
	subscription_id: string;
	invoice_id: string;
	attempt: number;
}

export interface SubscriptionCancelJobData {
	subscription_id: string;
	reason: string;
	cancel_at_period_end: boolean;
}

export interface SubscriptionPauseResumeJobData {
	subscription_id: string;
}

export interface SubscriptionIncompleteExpiryJobData {
	subscription_id: string;
}

export interface SubscriptionReminderJobData {
	subscription_id: string;
	kind: "trial" | "renewal";
	period_end: string;
}

export interface SubscriptionThresholdCheckJobData {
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
	| { type: "dunning_reminder"; data: SubscriptionDunningReminderJobData }
	| { type: "cancel"; data: SubscriptionCancelJobData }
	| { type: "pause"; data: SubscriptionPauseResumeJobData }
	| { type: "resume"; data: SubscriptionPauseResumeJobData }
	| { type: "incomplete_expiry"; data: SubscriptionIncompleteExpiryJobData }
	| { type: "reminder"; data: SubscriptionReminderJobData }
	| { type: "threshold_check"; data: SubscriptionThresholdCheckJobData }
	| { type: "renewal_check" }
	| { type: "trial_end_check" }
	| { type: "resume_check" }
	| { type: "dunning_check" }
	| { type: "incomplete_expiry_check" }
	| { type: "reminder_check" }
	| { type: "benefit_fulfillment_sweep" }
	| { type: "meter_credit_expiry_check" }
	| { type: "benefit_grant_expiry_check" }
	| { type: "meter_usage_rebuild"; data: MeterUsageRebuildJobData };

export interface MeterUsageRebuildJobData {
	meter_id: string;
	customer_id?: string;
	mark_ready?: boolean;
}

export type EmailJobData =
	| {
			type: "invoice.finalized";
			to: string;
			customer_id: string;
			data: {
				invoice_id: string;
				invoice_number: string;
				amount_due: number;
				currency?: Currency;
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
				amount_paid: number;
				currency?: Currency;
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
				currency?: Currency;
				receipt_link: string | null;
				payment_lines?: readonly string[];
			};
	  }
	| {
			type: "credit_note.issued";
			to: string;
			customer_id: string;
			data: {
				credit_note_id: string;
				credit_note_number: string;
				invoice_number: string;
				amount: number;
				currency?: Currency;
				reason: CreditNoteReason;
				pdf_link: string | null;
			};
	  }
	| {
			type: "invoice.payment_failed";
			to: string;
			customer_id: string;
			data: {
				subscription_id: string;
				invoice_id: string;
				invoice_number: string;
				amount_due: number;
				currency?: Currency;
				payment_link: string | null;
				attempt: number | null;
				max_attempts: number;
				error_code?: string;
				retry_class: RetryClass;
				next_attempt_at: number | null;
				episode_end: number;
				time_zone: string;
			};
	  }
	| {
			type: "invoice.payment_retry_upcoming";
			delivery_id?: string;
			to: string;
			customer_id: string;
			data: {
				invoice_id: string;
				invoice_number: string;
				amount_due: number;
				currency?: Currency;
				payment_link: string | null;
				attempt: number;
				max_attempts: number;
				next_attempt_at: number;
				time_zone: string;
				final_attempt: boolean;
				auto_charge: boolean;
			};
	  }
	| {
			type: "subscription.unpaid";
			to: string;
			customer_id: string;
			data: {
				subscription_id: string;
				invoice_id: string;
				invoice_number: string;
				amount_due: number;
				currency?: Currency;
				payment_link: string | null;
				max_attempts: number;
			};
	  }
	| {
			type: "invoice.upcoming";
			to: string;
			customer_id: string;
			data: {
				subscription_id: string;
				amount_due: number;
				currency?: Currency;
				renews_at: number;
				time_zone: string;
			};
	  }
	| {
			type: "subscription.trial_ending";
			to: string;
			customer_id: string;
			data: {
				subscription_id: string;
				trial_end: number;
				cancels_at_end?: boolean;
				amount_due?: number;
				currency?: Currency;
				charges_automatically?: boolean;
				time_zone: string;
			};
	  }
	| {
			type: "subscription.cancel_scheduled";
			to: string;
			customer_id: string;
			data: {
				subscription_id: string;
				cancel_at: number;
				time_zone: string;
				reason?: string;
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
				portal_link: string;
			};
	  }
	| {
			type: "usage_alert.threshold_reached";
			to: string;
			customer_id: string;
			data: {
				meter_name: string | null;
				usage: number;
				limit: number | null;
				threshold: { type: "PERCENT" | "UNITS"; value: number };
				blocked: boolean;
			};
	  };

export interface CallbackIntakeJobData {
	sealed: string;
	size: number;
}

export interface InternalQueues {
	webhook: Queue;
	payment: Queue;
	invoice: Queue;
	subscription: Queue;
	email?: Queue;
	/** Present only with `testClocks: true`. */
	testClock?: Queue;
	callbackIntake: Queue;
}

export interface ConnectionConfig {
	connection: ConnectionOptions;
	prefix?: string;
	testClocks?: boolean;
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
	callbackIntake?: QueueRetentionConfig;
}

export interface WorkerMechanicOpts {
	concurrency: number;
	limiter: { max: number; duration: number };
}

export interface QueueMechanicOpts {
	attempts: number;
	backoffType?: "exponential" | "fixed" | "custom";
	backoffDelay: number;
	jitter: number;
}
