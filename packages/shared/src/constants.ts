export enum Product {
	GOOD = "good",
	SERVICE = "service",
}

export enum PauseBehavior {
	KEEP_AS_DRAFT = "KEEP_AS_DRAFT",
	VOID = "VOID",
	MARK_UNCOLLECTIBLE = "MARK_UNCOLLECTIBLE",
}

export enum ProrationBehavior {
	CREATE_PRORATIONS = "CREATE_PRORATIONS",
	NONE = "NONE",
	ALWAYS_INVOICE = "ALWAYS_INVOICE",
}

export enum AgentIdentityStatus {
	ACTIVE = "ACTIVE",
	REVOKED = "REVOKED",
}

export enum AgentQuoteStatus {
	OPEN = "OPEN",
	ACCEPTED = "ACCEPTED",
	EXPIRED = "EXPIRED",
	CANCELED = "CANCELED",
}

export enum AgentOrderStatus {
	REQUIRES_APPROVAL = "REQUIRES_APPROVAL",
	APPROVED = "APPROVED",
	CHECKOUT_CREATED = "CHECKOUT_CREATED",
	COMPLETED = "COMPLETED",
	REJECTED = "REJECTED",
	CANCELED = "CANCELED",
	EXPIRED = "EXPIRED",
}

export enum Price {
	ONE_TIME = "ONE_TIME",
	RECURRING = "RECURRING",
	METERED = "METERED",
}

export enum TaxBehavior {
	EXCLUSIVE = "exclusive",
	INCLUSIVE = "inclusive",
}

export enum Model {
	FLAT = "FLAT",
	PER_UNIT = "PER_UNIT",
	TIERED = "TIERED",
	VOLUME = "VOLUME",
	PACKAGE = "PACKAGE",
}

export enum BillingInterval {
	DAY = "DAY",
	WEEK = "WEEK",
	MONTH = "MONTH",
	YEAR = "YEAR",
}

export enum UsageAggregation {
	COUNT = "COUNT",
	SUM = "SUM",
	MAX = "MAX",
	LAST_DURING_PERIOD = "LAST_DURING_PERIOD",
	LAST_EVER = "LAST_EVER",
	UNIQUE_COUNT = "UNIQUE_COUNT",
	MIN = "MIN",
	AVG = "AVG",
}

export enum TransformQuantityRound {
	UP = "UP",
	DOWN = "DOWN",
	NEAREST = "NEAREST",
}

export enum Discount {
	PERCENTAGE = "PERCENTAGE",
	FIXED_AMOUNT = "FIXED_AMOUNT",
}

export enum DiscountDuration {
	ONCE = "ONCE",
	FOREVER = "FOREVER",
	REPEATING = "REPEATING",
}

export enum SubscriptionStatus {
	INCOMPLETE = "INCOMPLETE",
	INCOMPLETE_EXPIRED = "INCOMPLETE_EXPIRED",
	TRIALING = "TRIALING",
	ACTIVE = "ACTIVE",
	PAST_DUE = "PAST_DUE",
	CANCELED = "CANCELED",
	UNPAID = "UNPAID",
	PAUSED = "PAUSED",
}

export enum CollectionMethod {
	CHARGE_AUTOMATICALLY = "CHARGE_AUTOMATICALLY",
	SEND_INVOICE = "SEND_INVOICE",
}

export enum TrialMissingPaymentMethod {
	CANCEL = "CANCEL",
	CREATE_INVOICE = "CREATE_INVOICE",
}

export enum UsageAction {
	INCREMENT = "INCREMENT",
	SET = "SET",
}

export enum InvoiceStatus {
	DRAFT = "DRAFT",
	OPEN = "OPEN",
	PAID = "PAID",
	VOID = "VOID",
	UNCOLLECTIBLE = "UNCOLLECTIBLE",
}

export enum InvoiceBillingReason {
	THRESHOLD = "THRESHOLD",
}

export enum EventsEnum {
	CUSTOMER_CREATED = "customer.created",
	CUSTOMER_UPDATED = "customer.updated",
	CUSTOMER_STATE_CHANGED = "customer.state_changed",
	CUSTOMER_DELETED = "customer.deleted",

	CUSTOMER_BALANCE_TRANSACTION_CREATED = "customer_balance_transaction.created",

	DISCOUNT_CREATED = "discount.created",
	DISCOUNT_UPDATED = "discount.updated",
	DISCOUNT_DELETED = "discount.deleted",
	DISCOUNT_REDEEMED = "discount.redeemed",
	DISCOUNT_EXPIRED = "discount.expired",
	DISCOUNT_MAX_USES_REACHED = "discount.max_uses_reached",

	TEST_CLOCK_CREATED = "test_clock.created",
	TEST_CLOCK_ADVANCING = "test_clock.advancing",
	TEST_CLOCK_READY = "test_clock.ready",
	TEST_CLOCK_FAILED = "test_clock.failed",
	TEST_CLOCK_DELETED = "test_clock.deleted",

	PAYMENT_METHOD_CREATED = "payment_method.created",
	PAYMENT_METHOD_UPDATED = "payment_method.updated",
	PAYMENT_METHOD_DELETED = "payment_method.deleted",
	PAYMENT_METHOD_ATTACHED = "payment_method.attached",
	PAYMENT_METHOD_DETACHED = "payment_method.detached",

	PAYMENT_INTENT_CREATED = "payment_intent.created",
	PAYMENT_INTENT_UPDATED = "payment_intent.updated",
	PAYMENT_INTENT_SUCCEEDED = "payment_intent.succeeded",
	PAYMENT_INTENT_FAILED = "payment_intent.failed",
	PAYMENT_INTENT_CANCELED = "payment_intent.canceled",
	PAYMENT_INTENT_REQUIRES_RECONCILIATION = "payment_intent.requires_reconciliation",

	PAYMENT_ATTEMPT_CREATED = "payment_attempt.created",
	PAYMENT_ATTEMPT_SUCCEEDED = "payment_attempt.succeeded",
	PAYMENT_ATTEMPT_FAILED = "payment_attempt.failed",
	PAYMENT_ATTEMPT_SUPERSEDED = "payment_attempt.superseded",

	PAYMENT_RECEIPT_DETECTED = "payment_receipt.detected",
	PAYMENT_RECEIPT_HELD = "payment_receipt.held",
	PAYMENT_RECEIPT_SETTLED = "payment_receipt.settled",
	PAYMENT_RECEIPT_NEEDS_REVIEW = "payment_receipt.needs_review",
	PAYMENT_RECEIPT_DROPPED = "payment_receipt.dropped",
	PAYMENT_RECEIPT_UNMATCHED = "payment_receipt.unmatched",
	PAYMENT_RECEIPT_CREDITED = "payment_receipt.credited",
	PAYMENT_RECEIPT_LINKED = "payment_receipt.linked",

	X402_PAYMENT_UNDELIVERED = "x402_payment.undelivered",
	X402_PAYMENT_DELIVERY_LOST = "x402_payment.delivery_lost",

	PROVIDER_NETWORK_UNHEALTHY = "provider.network_unhealthy",
	PROVIDER_NETWORK_RECOVERED = "provider.network_recovered",
	PROVIDER_ACCOUNT_CHANGED = "provider.account_changed",

	OPERATOR_APPROVAL_CREATED = "operator_approval.created",
	OPERATOR_APPROVAL_APPROVED = "operator_approval.approved",
	OPERATOR_APPROVAL_CANCELED = "operator_approval.canceled",

	TRANSACTION_CREATED = "transaction.created",
	TRANSACTION_UPDATED = "transaction.updated",
	TRANSACTION_SUCCEEDED = "transaction.succeeded",
	TRANSACTION_FAILED = "transaction.failed",
	TRANSACTION_REVERSED = "transaction.reversed",

	PRODUCT_CREATED = "product.created",
	PRODUCT_UPDATED = "product.updated",
	PRODUCT_DELETED = "product.deleted",

	PRICE_CREATED = "price.created",
	PRICE_UPDATED = "price.updated",
	PRICE_DELETED = "price.deleted",

	SUBSCRIPTION_CREATED = "subscription.created",
	SUBSCRIPTION_UPDATED = "subscription.updated",
	SUBSCRIPTION_DELETED = "subscription.deleted",
	SUBSCRIPTION_CANCELED = "subscription.canceled",
	SUBSCRIPTION_PAUSED = "subscription.paused",
	SUBSCRIPTION_RESUMED = "subscription.resumed",
	SUBSCRIPTION_TRIAL_WILL_END = "subscription.trial_will_end",

	SUBSCRIPTION_ITEM_CREATED = "subscription_item.created",
	SUBSCRIPTION_ITEM_UPDATED = "subscription_item.updated",
	SUBSCRIPTION_ITEM_DELETED = "subscription_item.deleted",

	SUBSCRIPTION_SEAT_ASSIGNED = "subscription_seat.assigned",
	SUBSCRIPTION_SEAT_REVOKED = "subscription_seat.revoked",

	ENTITLEMENT_OVERRIDE_CREATED = "entitlement_override.created",
	ENTITLEMENT_OVERRIDE_UPDATED = "entitlement_override.updated",
	ENTITLEMENT_OVERRIDE_DELETED = "entitlement_override.deleted",

	SUBSCRIPTION_SCHEDULE_CREATED = "subscription_schedule.created",
	SUBSCRIPTION_SCHEDULE_UPDATED = "subscription_schedule.updated",
	SUBSCRIPTION_SCHEDULE_COMPLETED = "subscription_schedule.completed",
	SUBSCRIPTION_SCHEDULE_CANCELED = "subscription_schedule.canceled",

	USAGE_RECORD_CREATED = "usage_record.created",

	METER_THRESHOLD_REACHED = "meter.threshold_reached",

	LEDGER_FINDING_DETECTED = "ledger.finding_detected",

	INVOICE_CREATED = "invoice.created",
	INVOICE_UPDATED = "invoice.updated",
	INVOICE_DELETED = "invoice.deleted",
	INVOICE_FINALIZED = "invoice.finalized",
	INVOICE_PAID = "invoice.paid",
	INVOICE_PAYMENT_SUCCEEDED = "invoice.payment_succeeded",
	INVOICE_PAYMENT_FAILED = "invoice.payment_failed",
	INVOICE_PAYMENT_REMINDER = "invoice.payment_reminder",
	INVOICE_PAYMENT_RETRY_UPCOMING = "invoice.payment_retry_upcoming",
	INVOICE_VOIDED = "invoice.voided",
	INVOICE_MARKED_UNCOLLECTIBLE = "invoice.marked_uncollectible",
	INVOICE_VAT_RELIEF_RECORDED = "invoice.vat_relief_recorded",
	INVOICE_SENT = "invoice.sent",
	INVOICE_UPCOMING = "invoice.upcoming",
	INVOICE_ITEM_CREATED = "invoice_item.created",
	INVOICE_ITEM_UPDATED = "invoice_item.updated",
	INVOICE_ITEM_DELETED = "invoice_item.deleted",

	CHECKOUT_SESSION_CREATED = "checkout_session.created",
	CHECKOUT_SESSION_COMPLETED = "checkout_session.completed",
	CHECKOUT_SESSION_EXPIRED = "checkout_session.expired",
	CHECKOUT_SESSION_UPDATED = "checkout_session.updated",

	PAYMENT_LINK_CREATED = "payment_link.created",
	PAYMENT_LINK_UPDATED = "payment_link.updated",

	AGENT_IDENTITY_CREATED = "agent_identity.created",
	AGENT_IDENTITY_UPDATED = "agent_identity.updated",
	AGENT_AUTHORIZATION_POLICY_CREATED = "agent_authorization_policy.created",
	AGENT_AUTHORIZATION_POLICY_UPDATED = "agent_authorization_policy.updated",
	AGENT_QUOTE_CREATED = "agent_quote.created",
	AGENT_QUOTE_UPDATED = "agent_quote.updated",
	AGENT_ORDER_CREATED = "agent_order.created",
	AGENT_ORDER_UPDATED = "agent_order.updated",

	WEBHOOK_ENDPOINT_CREATED = "webhook_endpoint.created",
	WEBHOOK_ENDPOINT_UPDATED = "webhook_endpoint.updated",
	WEBHOOK_ENDPOINT_DELETED = "webhook_endpoint.deleted",
	WEBHOOK_ENDPOINT_DISABLED = "webhook_endpoint.disabled",
	WEBHOOK_ENDPOINT_DELIVERY_FAILING = "webhook_endpoint.delivery_failing",
	WEBHOOK_ENDPOINT_TEST = "webhook_endpoint.test",
	WEBHOOK_DELIVERY_CREATED = "webhook_delivery.created",
	WEBHOOK_DELIVERY_UPDATED = "webhook_delivery.updated",

	EVENT_CREATED = "event.created",

	AUDIT_LOG_CREATED = "audit_log.created",

	REFUND_CREATED = "refund.created",
	REFUND_PROCESSING = "refund.processing",
	REFUND_SUCCEEDED = "refund.succeeded",
	REFUND_FAILED = "refund.failed",
	REFUND_CANCELED = "refund.canceled",
	REFUND_REVIEW_REQUIRED = "refund.review_required",

	PAYOUT_CREATED = "payout.created",
	PAYOUT_PROCESSING = "payout.processing",
	PAYOUT_SUCCEEDED = "payout.succeeded",
	PAYOUT_FAILED = "payout.failed",
	PAYOUT_CANCELED = "payout.canceled",
	PAYOUT_REVIEW_REQUIRED = "payout.review_required",

	ACCOUNT_BALANCE_UPDATED = "account_balance.updated",

	CREDIT_NOTE_CREATED = "credit_note.created",
	CREDIT_NOTE_VOIDED = "credit_note.voided",

	BENEFIT_CREATED = "benefit.created",
	BENEFIT_UPDATED = "benefit.updated",
	BENEFIT_DELETED = "benefit.deleted",

	BENEFIT_GRANT_GRANTED = "benefit_grant.granted",
	BENEFIT_GRANT_FAILED = "benefit_grant.failed",
	BENEFIT_GRANT_REVOKED = "benefit_grant.revoked",
	BENEFIT_GRANT_MANUAL_REVOCATION_REQUIRED = "benefit_grant.manual_revocation_required",

	BENEFIT_FULFILLMENT_DELIVERED = "benefit_fulfillment.delivered",
	BENEFIT_FULFILLMENT_FAILED = "benefit_fulfillment.failed",

	LICENSE_KEY_UPDATED = "license_key.updated",
}

export enum WebHookStatus {
	PENDING = "PENDING",
	PROCESSING = "PROCESSING",
	SUCCEEDED = "SUCCEEDED",
	FAILED = "FAILED",
	RETRYING = "RETRYING",
}

export enum WebHookTrigger {
	SYSTEM = "SYSTEM",
	MANUAL = "MANUAL",
	RETRY = "RETRY",
}

export enum WebhookEventShape {
	SNAPSHOT = "snapshot",
	THIN = "thin",
}

export enum WebhookEndpointDisabledReason {
	MANUAL = "manual",
	GONE = "gone",
	FAILING = "failing",
}

export enum ProviderCallbackOutcome {
	RECEIVED = "received",
	PROCESSED = "processed",
	DUPLICATE = "duplicate",
	UNMATCHED = "unmatched",
	REFUSED = "refused",
	DROPPED = "dropped",
	FAILED = "failed",
	INTERIM_RESULT = "interim_result",
}

export enum EmailDeliveryStatus {
	SENT = "sent",
	FAILED = "failed",
	HELD = "held",
}

export enum PluginHookDeliveryStatus {
	PENDING = "pending",
	COMPLETED = "completed",
	FAILED = "failed",
}

export enum CheckoutSessionMode {
	PAYMENT = "PAYMENT",
	SUBSCRIPTION = "SUBSCRIPTION",
}

export enum CheckoutSessionStatus {
	OPEN = "OPEN",
	COMPLETE = "COMPLETE",
	EXPIRED = "EXPIRED",
}

export enum PaymentIntentStatus {
	REQUIRES_CONFIRMATION = "REQUIRES_CONFIRMATION",
	PROCESSING = "PROCESSING",
	REQUIRES_ACTION = "REQUIRES_ACTION",
	SUCCEEDED = "SUCCEEDED",
	FAILED = "FAILED",
	CANCELED = "CANCELED",
}

export enum Transaction {
	PAYMENT = "PAYMENT",
	REFUND = "REFUND",
}

export enum TransactionStatus {
	PENDING = "PENDING",
	COMPLETED = "COMPLETED",
	FAILED = "FAILED",
	REVERSED = "REVERSED",
}

export enum SubscriptionScheduleStatus {
	PENDING = "PENDING",
	COMPLETED = "COMPLETED",
	CANCELED = "CANCELED",
	FAILED = "FAILED",
}

export enum AuditAction {
	CREATE = "CREATE",
	UPDATE = "UPDATE",
	DELETE = "DELETE",
	CANCEL = "CANCEL",
}

export enum AuditActor {
	PROVIDER = "PROVIDER",
	SYSTEM = "SYSTEM",
	API = "API",
}

export enum RefundReason {
	REQUESTED_BY_CUSTOMER = "REQUESTED_BY_CUSTOMER",
	DUPLICATE = "DUPLICATE",
	FRAUDULENT = "FRAUDULENT",
	OTHER = "OTHER",
	EXTERNAL_REVERSAL = "EXTERNAL_REVERSAL",
	RESOLUTION_CORRECTION = "RESOLUTION_CORRECTION",
	TRANSFER_MISSING = "TRANSFER_MISSING",
}

export enum CreditNoteStatus {
	ISSUED = "ISSUED",
	VOID = "VOID",
}

export enum CreditNoteOutcome {
	REDUCE_AMOUNT_DUE = "REDUCE_AMOUNT_DUE",
	REFUND = "REFUND",
	CUSTOMER_BALANCE = "CUSTOMER_BALANCE",
}

export enum CreditNoteReason {
	DUPLICATE = "DUPLICATE",
	FRAUDULENT = "FRAUDULENT",
	ORDER_CHANGE = "ORDER_CHANGE",
	PRODUCT_UNSATISFACTORY = "PRODUCT_UNSATISFACTORY",
	OTHER = "OTHER",
}

export enum RefundStatus {
	PENDING = "PENDING",
	PROCESSING = "PROCESSING",
	SUCCEEDED = "SUCCEEDED",
	FAILED = "FAILED",
	CANCELED = "CANCELED",
}

export enum PayoutStatus {
	PENDING = "PENDING",
	PROCESSING = "PROCESSING",
	SUCCEEDED = "SUCCEEDED",
	FAILED = "FAILED",
	CANCELED = "CANCELED",
}

export enum LedgerAccount {
	PROVIDER_CLEARING = "PROVIDER_CLEARING",
	CUSTOMER_RECEIVABLE = "CUSTOMER_RECEIVABLE",
	REVENUE = "REVENUE",
	DEFERRED_REVENUE = "DEFERRED_REVENUE",
	REFUNDS_PAYABLE = "REFUNDS_PAYABLE",
	CREDITS_LIABILITY = "CREDITS_LIABILITY",
	/** VAT collected on behalf of KRA. */
	VAT_PAYABLE = "VAT_PAYABLE",
	CUSTOMER_BALANCE = "CUSTOMER_BALANCE",
	PROVIDER_PAYOUT_FLOAT = "PROVIDER_PAYOUT_FLOAT",
	PAYOUTS_PAYABLE = "PAYOUTS_PAYABLE",
	PROVIDER_FEES = "PROVIDER_FEES",
	ROUNDING_DIFFERENCES = "ROUNDING_DIFFERENCES",
}

export const PROVIDER_LEDGER_ACCOUNTS = [
	LedgerAccount.PROVIDER_CLEARING,
	LedgerAccount.PROVIDER_PAYOUT_FLOAT,
	LedgerAccount.PROVIDER_FEES,
] as const;

export type ProviderLedgerAccount = (typeof PROVIDER_LEDGER_ACCOUNTS)[number];

export enum CustomerBalanceTransactionType {
	PRORATION_CREDIT = "PRORATION_CREDIT",
	PAYMENT_RECEIPT = "PAYMENT_RECEIPT",
	INVOICE_APPLIED = "INVOICE_APPLIED",
	INVOICE_VOID_RETURNED = "INVOICE_VOID_RETURNED",
	REFUND = "REFUND",
	REFUND_RETURNED = "REFUND_RETURNED",
	REFUND_RECLAIMED = "REFUND_RECLAIMED",
	ADJUSTMENT = "ADJUSTMENT",
	CREDIT_NOTE = "CREDIT_NOTE",
	CREDIT_NOTE_VOID = "CREDIT_NOTE_VOID",
	PAYOUT = "PAYOUT",
	PAYOUT_RETURNED = "PAYOUT_RETURNED",
	PAYOUT_RECLAIMED = "PAYOUT_RECLAIMED",
}

export enum LedgerDirection {
	DEBIT = "DEBIT",
	CREDIT = "CREDIT",
}

export enum BenefitType {
	CUSTOM = "CUSTOM",
	CREDITS = "CREDITS",
	LICENSE_KEYS = "LICENSE_KEYS",
	FEATURE_FLAG = "FEATURE_FLAG",
	FILE_DOWNLOADS = "FILE_DOWNLOADS",
	DISCORD = "DISCORD",
	GITHUB_REPOSITORY = "GITHUB_REPOSITORY",
	SLACK_CONNECT = "SLACK_CONNECT",
	LIMIT = "LIMIT",
}

export enum BenefitGrantStatus {
	PENDING = "PENDING",
	GRANTED = "GRANTED",
	REVOKED = "REVOKED",
	FAILED = "FAILED",
}

export enum BenefitFulfillmentStatus {
	PENDING = "PENDING",
	DELIVERED = "DELIVERED",
	FAILED = "FAILED",
	REVOCATION_REQUIRED = "REVOCATION_REQUIRED",
}

export enum LicenseKeyStatus {
	GRANTED = "GRANTED",
	REVOKED = "REVOKED",
	DISABLED = "DISABLED",
}

export enum SeatStatus {
	ASSIGNED = "ASSIGNED",
	REVOKED = "REVOKED",
}

export enum TestClockStatus {
	READY = "READY",
	ADVANCING = "ADVANCING",
	FAILED = "FAILED",
}
