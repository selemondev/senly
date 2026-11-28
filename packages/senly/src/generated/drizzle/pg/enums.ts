/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */

import { pgEnum } from "drizzle-orm/pg-core";

export const customerBalanceTransactionType = pgEnum(
	"customer_balance_transaction_type",
	[
		"PRORATION_CREDIT",
		"PAYMENT_RECEIPT",
		"INVOICE_APPLIED",
		"INVOICE_VOID_RETURNED",
		"REFUND",
		"REFUND_RETURNED",
		"REFUND_RECLAIMED",
		"ADJUSTMENT",
		"CREDIT_NOTE",
		"CREDIT_NOTE_VOID",
		"PAYOUT",
		"PAYOUT_RETURNED",
		"PAYOUT_RECLAIMED",
	],
);

export const agentIdentityStatus = pgEnum("agent_identity_status", [
	"ACTIVE",
	"REVOKED",
]);

export const productType = pgEnum("product_type", ["good", "service"]);

export const priceType = pgEnum("price_type", [
	"ONE_TIME",
	"RECURRING",
	"METERED",
]);

export const modelType = pgEnum("model_type", [
	"FLAT",
	"PER_UNIT",
	"TIERED",
	"VOLUME",
	"PACKAGE",
]);

export const billingIntervalType = pgEnum("billing_interval_type", [
	"DAY",
	"WEEK",
	"MONTH",
	"YEAR",
]);

export const usageAggregationType = pgEnum("usage_aggregation_type", [
	"COUNT",
	"SUM",
	"MAX",
	"LAST_DURING_PERIOD",
	"LAST_EVER",
	"UNIQUE_COUNT",
	"MIN",
	"AVG",
]);

export const discountType = pgEnum("discount_type", [
	"PERCENTAGE",
	"FIXED_AMOUNT",
]);

export const discountDuration = pgEnum("discount_duration", [
	"ONCE",
	"FOREVER",
	"REPEATING",
]);

export const subscriptionStatusType = pgEnum("subscription_status_type", [
	"INCOMPLETE",
	"INCOMPLETE_EXPIRED",
	"TRIALING",
	"ACTIVE",
	"PAST_DUE",
	"CANCELED",
	"UNPAID",
	"PAUSED",
]);

export const collectionMethodType = pgEnum("collection_method_type", [
	"CHARGE_AUTOMATICALLY",
	"SEND_INVOICE",
]);

export const invoicePartialPayments = pgEnum("invoice_partial_payments", [
	"allowed",
	"disallowed",
]);
export const trialMissingPaymentMethodType = pgEnum(
	"trial_missing_payment_method_type",
	["CANCEL", "CREATE_INVOICE"],
);

export const invoiceStatus = pgEnum("invoice_status", [
	"DRAFT",
	"OPEN",
	"PAID",
	"VOID",
	"UNCOLLECTIBLE",
]);

export const invoiceBillingReason = pgEnum("invoice_billing_reason", [
	"THRESHOLD",
]);

export const webhookEventShape = pgEnum("webhook_event_shape", [
	"snapshot",
	"thin",
]);

export const webhookEndpointDisabledReason = pgEnum(
	"webhook_endpoint_disabled_reason",
	["manual", "gone", "failing"],
);

export const webhookEventStatus = pgEnum("webhook_event_status", [
	"PENDING",
	"PROCESSING",
	"SUCCEEDED",
	"FAILED",
	"RETRYING",
]);

export const webhookTrigger = pgEnum("webhook_trigger", [
	"SYSTEM",
	"MANUAL",
	"RETRY",
]);

export const checkoutSession = pgEnum("checkout_session", [
	"PAYMENT",
	"SUBSCRIPTION",
]);

export const checkoutSessionStatus = pgEnum("checkout_session_status", [
	"OPEN",
	"COMPLETE",
	"EXPIRED",
]);

export const paymentIntentStatus = pgEnum("payment_intent_status", [
	"REQUIRES_CONFIRMATION",
	"PROCESSING",
	"REQUIRES_ACTION",
	"SUCCEEDED",
	"FAILED",
	"CANCELED",
]);

export const transactionType = pgEnum("transaction_type", [
	"PAYMENT",
	"REFUND",
]);

export const transactionStatus = pgEnum("transaction_status", [
	"PENDING",
	"COMPLETED",
	"FAILED",
	"REVERSED",
]);

export const agentQuoteStatus = pgEnum("agent_quote_status", [
	"OPEN",
	"ACCEPTED",
	"EXPIRED",
	"CANCELED",
]);

export const agentOrderStatus = pgEnum("agent_order_status", [
	"REQUIRES_APPROVAL",
	"APPROVED",
	"CHECKOUT_CREATED",
	"COMPLETED",
	"CANCELED",
	"EXPIRED",
	"REJECTED",
]);

export const auditAction = pgEnum("audit_action", [
	"CREATE",
	"UPDATE",
	"DELETE",
	"CANCEL",
]);

export const auditActor = pgEnum("audit_actor", ["PROVIDER", "SYSTEM", "API"]);

export const subscriptionScheduleStatus = pgEnum(
	"subscription_schedule_status",
	["PENDING", "COMPLETED", "CANCELED", "FAILED"],
);

export const refundReason = pgEnum("refund_reason", [
	"REQUESTED_BY_CUSTOMER",
	"DUPLICATE",
	"FRAUDULENT",
	"OTHER",
	"EXTERNAL_REVERSAL",
	"RESOLUTION_CORRECTION",
	"TRANSFER_MISSING",
]);

export const refundStatus = pgEnum("refund_status", [
	"PENDING",
	"PROCESSING",
	"SUCCEEDED",
	"FAILED",
	"CANCELED",
]);

export const payoutStatus = pgEnum("payout_status", [
	"PENDING",
	"PROCESSING",
	"SUCCEEDED",
	"FAILED",
	"CANCELED",
]);

export const ledgerAccount = pgEnum("ledger_account", [
	"PROVIDER_CLEARING",
	"CUSTOMER_RECEIVABLE",
	"REVENUE",
	"DEFERRED_REVENUE",
	"REFUNDS_PAYABLE",
	"CREDITS_LIABILITY",
	"VAT_PAYABLE",
	"CUSTOMER_BALANCE",
	"PROVIDER_PAYOUT_FLOAT",
	"PAYOUTS_PAYABLE",
	"PROVIDER_FEES",
	"ROUNDING_DIFFERENCES",
]);

export const ledgerDirection = pgEnum("ledger_direction", ["DEBIT", "CREDIT"]);

export const benefitType = pgEnum("benefit_type", [
	"CUSTOM",
	"CREDITS",
	"LICENSE_KEYS",
	"FEATURE_FLAG",
	"FILE_DOWNLOADS",
	"DISCORD",
	"GITHUB_REPOSITORY",
	"SLACK_CONNECT",
	"LIMIT",
]);

export const benefitGrantStatus = pgEnum("benefit_grant_status", [
	"PENDING",
	"GRANTED",
	"REVOKED",
	"FAILED",
]);

export const licenseKeyStatus = pgEnum("license_key_status", [
	"GRANTED",
	"REVOKED",
	"DISABLED",
]);

export const seatStatus = pgEnum("seat_status", ["ASSIGNED", "REVOKED"]);

export const benefitFulfillmentProvider = pgEnum(
	"benefit_fulfillment_provider",
	["DISCORD", "GITHUB_REPOSITORY", "SLACK_CONNECT"],
);

export const benefitFulfillmentStatus = pgEnum("benefit_fulfillment_status", [
	"PENDING",
	"DELIVERED",
	"FAILED",
	"REVOCATION_REQUIRED",
]);

export const benefitOauthProvider = pgEnum("benefit_oauth_provider", [
	"DISCORD",
	"GITHUB_REPOSITORY",
]);

export const testClockStatus = pgEnum("test_clock_status", [
	"READY",
	"ADVANCING",
	"FAILED",
]);

export const providerCallbackOutcome = pgEnum("provider_callback_outcome", [
	"received",
	"processed",
	"duplicate",
	"unmatched",
	"refused",
	"dropped",
	"failed",
	"interim_result",
]);

export const creditNoteStatus = pgEnum("credit_note_status", [
	"ISSUED",
	"VOID",
]);

export const creditNoteOutcome = pgEnum("credit_note_outcome", [
	"REDUCE_AMOUNT_DUE",
	"REFUND",
	"CUSTOMER_BALANCE",
]);

export const creditNoteReason = pgEnum("credit_note_reason", [
	"DUPLICATE",
	"FRAUDULENT",
	"ORDER_CHANGE",
	"PRODUCT_UNSATISFACTORY",
	"OTHER",
]);

export const emailDeliveryStatus = pgEnum("email_delivery_status", [
	"sent",
	"failed",
	"held",
]);

export const limitUsageOperation = pgEnum("limit_usage_operation", [
	"add",
	"set",
]);

export const pluginHookDeliveryStatus = pgEnum("plugin_hook_delivery_status", [
	"pending",
	"completed",
	"failed",
]);

export const paymentAttemptFlow = pgEnum("payment_attempt_flow", [
	"PUSH_PROMPT",
	"PAYER_TRANSFER",
	"UNSOLICITED",
]);

export const paymentAttemptStatus = pgEnum("payment_attempt_status", [
	"STARTED",
	"PENDING",
	"OUTCOME_UNKNOWN",
	"SUCCEEDED",
	"SUCCEEDED_LATE",
	"FAILED",
	"SUPERSEDED",
]);

export const paymentInstanceMode = pgEnum("payment_instance_mode", [
	"live",
	"test",
]);

export const providerWatchCursorStatus = pgEnum(
	"provider_watch_cursor_status",
	["ACTIVE", "PAUSED", "FAILING"],
);

export const paymentReceiptStatus = pgEnum("payment_receipt_status", [
	"DETECTED",
	"FINAL",
	"HELD",
	"SETTLED",
	"NEEDS_REVIEW",
	"UNMATCHED",
	"IGNORED",
	"DROPPED",
]);

export const taxBehaviorType = pgEnum("tax_behavior_type", [
	"exclusive",
	"inclusive",
]);

export const reportingObjectType = pgEnum("reporting_object_type", [
	"invoice",
	"credit_note",
	"payment_intent",
	"refund",
	"payout",
]);

export const providerRequestStatus = pgEnum("provider_request_status", [
	"not_sent",
	"sent",
	"outcome_unknown",
	"answered",
	"exhausted",
]);

export const operatorApprovalStatus = pgEnum("operator_approval_status", [
	"pending",
	"approved",
	"canceled",
]);

export const operatorApprovalKind = pgEnum("operator_approval_kind", [
	"second_actor",
	"timed_self",
]);

export const refundTransferStatus = pgEnum("refund_transfer_status", [
	"awaiting_approval",
	"awaiting_transfer",
	"checking",
	"verified",
	"rejected",
	"missing",
]);

export const x402PaymentStatus = pgEnum("x402_payment_status", [
	"VERIFIED",
	"CLAIMED",
	"SETTLING",
	"DELIVERED",
	"UNCONFIRMED",
	"UNDELIVERED",
	"VOIDED",
	"DELIVERY_LOST",
]);
