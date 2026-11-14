import { defineErrorCodes } from "./types/error-codes";
export const SENLY_BASE_ERROR_CODES = defineErrorCodes({
	INTERNAL_SERVER_ERROR: "An unexpected internal error occurred",
	INTERNAL_ERROR: "An internal processing error occurred",
	SERVICE_UNAVAILABLE: "Service is temporarily unavailable",
	DATABASE_UNAVAILABLE: "Database connection is unavailable",
	DATABASE_TRANSACTIONS_REQUIRED:
		"The operation needs a database transaction that this server cannot open",
	RATE_LIMIT_EXCEEDED: "Rate limit exceeded. Retry after the indicated time",
	INVALID_JSON: "Request body contains invalid JSON",
	METHOD_NOT_ALLOWED: "The path does not support this HTTP method",
	INVALID_FIELD_TYPE: "One or more fields have an invalid type",
	NO_FIELDS_PROVIDED: "Request body must contain at least one field to update",
	IDEMPOTENCY_KEY_TOO_LONG:
		"Idempotency key exceeds the maximum allowed length",
	INVALID_UUID: "Invalid UUID format",
	INVALID_LIMIT: "Invalid pagination limit",
	INVALID_CURSOR: "Pagination cursor names no object in this list",
	INVALID_TIME_ZONE: "Time zone is not an IANA time zone name",
	INVALID_STATUS: "Invalid status value",
	INVALID_URL: "Invalid URL format",
	URL_NOT_HTTPS: "Webhook endpoint URL must use HTTPS",
	INVALID_AMOUNT:
		"Amount must be a positive integer in the smallest currency unit",
	PAYMENT_AMOUNT_EXCEEDS_LIMIT:
		"Amount is above the M-PESA limit of KES 250,000 per payment",
	INVALID_PHONE_NUMBER: "Invalid phone number format",
	PHONE_NUMBER_ALREADY_IN_USE:
		"Phone number is already in use by another customer",
	INVALID_PROVIDER: "Invalid payment provider. Must be DARAJA",
	INVALID_API_VERSION: "Invalid API version",
	INVALID_EVENT_TYPE: "Invalid or unrecognized event type",
	INVALID_QUANTITY: "Quantity must be a positive integer",
	INVALID_RECORDED_AT: "Invalid recorded_at timestamp",
	RECORDED_AT_IN_FUTURE: "recorded_at cannot be in the future",
	TIMESTAMP_IN_FUTURE:
		"Meter event timestamp is more than 5 minutes after the current time",
	TIMESTAMP_TOO_OLD:
		"Meter event timestamp is more than 35 days before the current time",
	METER_EVENT_CANCEL_WINDOW_CLOSED:
		"Meter event was recorded more than 24 hours ago and can no longer be canceled",
	METER_EVENT_PERIOD_INVOICED:
		"Meter event falls in a billing period that is already invoiced",
	USAGE_RECORD_CANCEL_WINDOW_CLOSED:
		"Usage record was recorded more than 24 hours ago and can no longer be canceled",
	USAGE_RECORD_PERIOD_INVOICED:
		"Usage record falls in a billing period that is already invoiced",
	CUSTOMER_NOT_FOUND: "Customer not found",
	CUSTOMER_HAS_BALANCE: "Customer has a balance above 0 and cannot be deleted",
	CUSTOMER_BALANCE_INSUFFICIENT: "Debit is larger than the customer's balance",
	CUSTOMER_BALANCE_TRANSACTION_NOT_FOUND:
		"Customer balance transaction not found",
	PRODUCT_NOT_FOUND: "Product not found",
	PRICE_NOT_FOUND: "Price not found",
	INVALID_PRICING_MODEL:
		"Price tiers are only supported for TIERED and VOLUME pricing models",
	INVALID_TIERS: "At least one tier is required",
	INVALID_TIER_ORDER: "Tiers must be in strictly ascending order by up_to",
	INVALID_TIER_VALUE:
		"Tier has an invalid value for up_to, unit_amount, or flat_amount",
	INVALID_UP_TO: "Invalid up_to value",
	INVALID_UNIT_AMOUNT: "Invalid unit_amount value",
	INVALID_FLAT_AMOUNT: "Invalid flat_amount value",
	MISSING_INFINITY_TIER:
		"Exactly one tier must have up_to as null (the infinity tier)",
	MULTIPLE_INFINITY_TIERS: "Only one tier can have up_to as null",
	DUPLICATE_UP_TO: "Duplicate up_to values are not allowed",
	TIERS_ALREADY_EXIST:
		"Price tiers already exist for this price. Use PUT to replace",
	TIERS_REQUIRED: "At least one tier is required",
	TIERS_MAX_EXCEEDED: "Maximum number of tiers exceeded",
	NO_TIERS_FOUND: "No price tiers found for this price",
	DISCOUNT_NOT_FOUND: "Discount not found",
	DISCOUNT_NOT_STARTED: "Discount has not started yet",
	DISCOUNT_EXPIRED: "Discount has expired",
	DISCOUNT_MAX_USES_REACHED: "Discount has reached its maximum redemptions",
	DISCOUNT_CUSTOMER_LIMIT_REACHED:
		"Customer has reached the maximum redemptions of this discount",
	SUBSCRIPTION_NOT_FOUND: "Subscription not found",
	SUBSCRIPTION_NOT_ACTIVE: "Subscription is not in an active state",
	SUBSCRIPTION_SCHEDULE_NOT_FOUND: "Subscription schedule not found",
	SUBSCRIPTION_SCHEDULE_EXISTS:
		"The subscription already has a pending schedule. Cancel it before scheduling another change.",
	SUBSCRIPTION_SCHEDULE_NOT_PENDING:
		"Only a PENDING subscription schedule can be canceled.",
	SUBSCRIPTION_ITEM_NOT_FOUND: "Subscription item not found",
	ENTITLEMENT_OVERRIDE_SUBSCRIPTION_NOT_LIVE:
		"Limit overrides apply only to ACTIVE, TRIALING or PAST_DUE subscriptions",
	ENTITLEMENT_OVERRIDE_NOT_FOUND:
		"The subscription has no override for this key",
	LIMIT_USAGE_OUT_OF_RANGE:
		"The add would take the count below 0 or above 2147483647",
	METER_ALREADY_SUBSCRIBED:
		"The customer already has a live subscription that bills this meter",
	METER_INACTIVE: "The price bills a meter that is inactive",
	PRICE_TIERS_INCOMPLETE:
		"The tiered or volume price has no tier with up_to null",
	SUBSCRIPTION_PERIOD_PENDING_RENEWAL:
		"The subscription's current period has ended and its renewal has not run yet",
	SUBSCRIPTION_ITEM_DUPLICATE_PRICE:
		"The subscription already has a live item on this price",
	NOT_USAGE_BASED:
		"This operation is only supported for usage-based subscriptions",
	USAGE_AGGREGATION_NEEDS_METER:
		"UNIQUE_COUNT needs a meter; a price billed from usage records cannot count unique values",
	INVOICE_NOT_FOUND: "Invoice not found",
	INVOICE_PAYMENT_IN_PROGRESS:
		"Invoice has a payment in progress; apply the balance after it ends",
	PAYMENT_INTENT_NOT_FOUND: "Payment intent not found",
	PAYMENT_INTENT_NOT_UPDATABLE:
		"Payment intent cannot be updated in its current state",
	PAYMENT_INTENT_NOT_CONFIRMED: "Payment intent has not been confirmed",
	PAYMENT_INTENT_ALREADY_PROCESSING: "Payment intent is already processing",
	PAYMENT_INTENT_AMOUNT_STALE:
		"Payment intent amount is above its invoice's amount due",
	PAYMENT_INTENT_ALREADY_SUCCEEDED: "Payment intent has already succeeded",
	PAYMENT_INTENT_ALREADY_FAILED: "Payment intent has already failed",
	PAYMENT_INTENT_ALREADY_CANCELED: "Payment intent has already been canceled",
	PAYMENT_INTENT_ALREADY_REQUIRES_ACTION:
		"Payment intent already requires action",
	PAYMENT_INTENT_RECONCILIATION_NOT_REQUIRED:
		"Payment intent has no unreconciled M-PESA payment to credit",
	INVALID_STATUS_TRANSITION:
		"Invalid status transition for this payment intent",
	PAYMENT_RECEIPT_NOT_FOUND: "Payment receipt not found",
	PAYMENT_RECEIPT_ALREADY_APPLIED:
		"Payment receipt is already applied to an invoice or a customer balance",
	PAYMENT_RECEIPT_UNVERIFIED:
		"Payment receipt is not yet confirmed with Safaricom",
	PAYMENT_RECEIPT_CONFLICTING:
		"Payment receipt has conflicting confirmations from Safaricom",
	PAYMENT_INTENT_ALREADY_REVERSED:
		"Payment intent has nothing left to reverse, and an external reversal is recorded on it",
	REFUND_LINKED_TO_CREDIT_NOTE:
		"The refund pays out an issued credit note and cannot be canceled",
	CREDIT_NOTE_NOT_FOUND: "Credit note not found",
	CREDIT_NOTE_INVOICE_NOT_CREDITABLE:
		"Credit notes apply to OPEN or PAID invoices only",
	CREDIT_NOTE_OUTCOME_NOT_ALLOWED:
		"The credit note outcome does not fit the invoice status",
	CREDIT_NOTE_AMOUNT_EXCEEDS_INVOICE:
		"The credit note amount is more than is left to credit",
	CREDIT_NOTE_LINE_NOT_FOUND: "The invoice item is not on this invoice",
	CREDIT_NOTE_REFUND_UNAVAILABLE:
		"The invoice has no M-PESA payment left to refund for this amount",
	CREDIT_NOTE_NOT_VOIDABLE: "The credit note cannot be voided",
	REFUND_PROVIDER_REFERENCE_IN_USE:
		"Another refund already holds this provider reference",
	PAYMENT_METHOD_NOT_FOUND: "Payment method not found",
	STK_PUSH_FAILED: "STK push initiation failed",
	PAYMENT_FAILED: "Payment processing failed",
	USAGE_RECORD_NOT_FOUND: "Usage record not found",
	USAGE_RECORD_ON_METERED_PRICE:
		"The price bills from meter events and refuses usage records",
	INVOICE_ITEM_USAGE_PERIOD_FIXED:
		"The invoice item bills meter usage, and its period cannot change",
	INVOICE_ITEM_AMOUNT_REQUIRED:
		"Send quantity and unit_amount together with price_id on an invoice item that bills usage or tiered pricing",
	INVALID_LINE_TAX: "The tax plugin returned an invalid line tax result",
	WEBHOOK_ENDPOINT_NOT_FOUND: "Webhook endpoint not found",
	WEBHOOK_DELIVERY_IN_PROGRESS:
		"Webhook delivery is being sent; replay it after the attempt finishes",
	DUPLICATE_WEBHOOK_URL: "A webhook endpoint with this URL already exists",
	WEBHOOK_ENDPOINT_SECRET_SHARED:
		"Webhook endpoint signs with the shared instance secret; rotate the secret to give it one of its own",
	INVALID_WEBHOOK_SECRET:
		"Webhook secret must be whsec_ plus base64 of 24 to 64 random bytes",
	INVALID_INSTANCE_WEBHOOK_SECRET:
		"The instance webhook secret must be base64 or base64url of 24 to 64 random bytes, with or without the whsec_ prefix",
	WEBHOOK_ENDPOINT_SECRET_UNREADABLE:
		"Webhook endpoint secret does not open with the current instance secret; rotate the secret to replace it",
	WEBHOOK_ENDPOINT_DISABLED:
		"Webhook endpoint is disabled; enable it before sending or replaying deliveries",
	WEBHOOK_DELIVERY_PAYLOAD_REDACTED:
		"Webhook delivery payload was removed after the retention window",
	EVENTS_REQUIRED: "At least one event type is required",
	EVENT_NOT_FOUND: "Event not found",
	PROVIDER_CALLBACK_NOT_FOUND: "Provider callback not found",
	INVALID_DUNNING_CONFIG:
		"A dunning option in createSenly is out of range. Set it to an allowed value, or remove it to use the default.",
	INVALID_REMINDER_LEAD_CONFIG:
		"A subscriptions reminder lead in createSenly is out of range. Set it to an allowed value, or remove it to use the default.",
	REPORT_RANGE_TOO_LARGE:
		"A report covers at most 366 periods. Shorten the range or use a longer interval.",
	TEST_CLOCKS_DISABLED:
		"Test clocks are turned off. Set testClocks: true in createSenly and run the app with NODE_ENV=development to use them.",
	TEST_CLOCKS_NOT_ALLOWED_IN_PRODUCTION:
		"Test clocks need NODE_ENV=development. Set NODE_ENV=development or remove testClocks: true from this config.",
	TEST_CLOCK_NOT_FOUND:
		"No test clock with this id. List clocks to find the right one.",
	TEST_CLOCK_TIME_BACKWARDS:
		"Test clocks only move forward. Choose a time after the clock's current time.",
	TEST_CLOCK_ADVANCING:
		"This test clock is already advancing. Wait for test_clock.ready, then advance again.",
	TEST_CLOCK_ADVANCE_TOO_FAR:
		"This advance covers more than two billing periods. Advance to the latest allowed time, then advance again.",
	TEST_CLOCK_NO_NEXT_EVENT:
		"No billing event is due on this test clock before the latest allowed advance time. Create or change a subscription, or advance to a time.",
	TEST_CLOCK_CUSTOMER_LIMIT:
		"A test clock holds at most 100 customers. Create another clock for more.",
	TEST_CLOCK_CUSTOMER_IMMUTABLE:
		"A customer's test clock is set when the customer is created and can't change. Create a new customer on the other clock.",
	INVALID_TEST_CLOCK_OUTCOME:
		"Unknown payment outcome. Use one of the allowed outcomes.",
	TEST_CLOCK_ACCOUNT_NOT_ON_CLOCK:
		"This paybill account belongs to a customer outside this clock. Use an account on this clock, or an unknown account to test unmatched payments.",
	TEST_CLOCK_ADVANCE_FAILED:
		"The test clock stopped at an event that failed. See the cause, fix it, and advance again to resume.",
	TEST_CLOCK_WAIT_TIMEOUT:
		"The test clock was still advancing when the wait ended. Check that a worker processes the test-clock-advance queue, or wait longer.",
});
