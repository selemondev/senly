import { defineErrorCodes } from "./types/error-codes";
export const SENLY_BASE_ERROR_CODES = defineErrorCodes({
	INTERNAL_SERVER_ERROR: "An unexpected internal error occurred",
	INTERNAL_ERROR: "An internal processing error occurred",
	SERVICE_UNAVAILABLE: "Service is temporarily unavailable",
	DATABASE_UNAVAILABLE: "Database connection is unavailable",
	DATABASE_LOCK_CONFLICT:
		"Another request held a lock on the same rows; the request can be retried",
	DATABASE_TRANSACTIONS_REQUIRED:
		"The operation needs a database transaction that this server cannot open",
	SCHEMA_VERSION_MISMATCH:
		"The database schema version differs from the version this build needs",
	SCHEMA_MIGRATING: "A senly migrate run on the database has not finished",
	SCHEMA_NOT_MIGRATED:
		"The database is missing a table or column; run npx @senly/cli migrate",
	INSTANCE_MODE_CHANGED:
		"The database takes payments in the other mode, test or live, than this server",
	RECEIVING_ACCOUNT_CHANGED:
		"The database pins a different receiving account for this network than this server runs with",
	OPERATOR_ACTOR_INVALID:
		"Actor must be 3 to 64 characters and cannot start with studio:",
	OPERATOR_APPROVAL_NOT_FOUND: "Operator approval not found",
	OPERATOR_APPROVAL_NOT_PENDING:
		"Operator approval is no longer pending and cannot be changed",
	OPERATOR_APPROVAL_SELF_TOO_EARLY:
		"The requesting actor cannot self-approve before 24 hours have elapsed",
	OPERATOR_APPROVAL_SECOND_ACTOR_REQUIRED:
		"The requesting actor can never approve this request; another operator must approve it",
	REQUEST_BODY_TOO_LARGE: "Request body is larger than the route accepts",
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
	INVALID_DUNNING_OVERRIDE:
		"A dunning override on a subscription or product has a field outside its allowed range",
	INVALID_STATUS: "Invalid status value",
	INVALID_URL: "Invalid URL format",
	URL_NOT_HTTPS: "Webhook endpoint URL must use HTTPS",
	INVALID_AMOUNT:
		"Amount must be a positive integer in the smallest currency unit",
	PAYMENT_AMOUNT_EXCEEDS_LIMIT:
		"Amount is above the maximum limit per payment for this payment method",
	INVALID_PHONE_NUMBER: "Invalid phone number format",
	PHONE_NUMBER_ALREADY_IN_USE:
		"Phone number is already in use by another customer",
	INVALID_PROVIDER: "Invalid payment provider. Must be DARAJA",
	INVALID_API_VERSION: "Invalid API version",
	INVALID_EVENT_TYPE: "Invalid or unrecognized event type",
	INVALID_QUANTITY: "Quantity must be a positive integer",
	INVALID_RECORDED_AT: "Invalid recorded_at timestamp",
	RECORDED_AT_IN_FUTURE:
		"recorded_at is more than 5 minutes after the current time",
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
	CUSTOMER_HAS_OPEN_PAYMENTS:
		"Customer has open payments, receipts, refunds or payouts and cannot be anonymized",
	CUSTOMER_BALANCE_INSUFFICIENT: "Debit is larger than the customer's balance",
	CUSTOMER_BALANCE_DRIFT:
		"Customer balance cache differs from the latest balance ledger entry",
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
	LIMIT_REACHED: "The add would take the count past the customer's limit",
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
	INVOICE_OWNERSHIP_MISMATCH: "The invoice does not belong to this customer",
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
	INVALID_STATUS_TRANSITION:
		"Invalid status transition for this payment intent",
	NOT_FOUND: "Resource not found",
	PAYMENT_RECEIPT_NOT_FOUND: "Payment receipt not found",
	PAYMENT_RECEIPT_NOT_REVIEWABLE:
		"Payment receipt is not in a reviewable status",
	PAYMENT_RECEIPT_COMPETING_HINTS:
		"Multiple payment attempts hint at this receipt; set confirm_competing_hints to true after verifying ownership",
	PAYMENT_RECEIPT_SCREENING_BLOCKED:
		"Payment receipt failed screening; set override_screening to true to resolve it",
	PAYMENT_RECEIPT_PREDATES_ATTEMPT:
		"Payment receipt occurred before the target payment attempt was created; set transfer_predates_attempt to true to apply it",
	PAYMENT_ATTEMPT_NOT_FOUND: "Payment attempt not found",
	PAYMENT_ATTEMPT_NOT_APPLICABLE:
		"Payment attempt cannot receive this payment receipt in its current state",
	PAYMENT_RECEIPT_NOT_SETTLED: "Payment receipt is not settled",
	PAYMENT_RECEIPT_NOT_BALANCE_FUNDED:
		"Payment receipt is not funded to customer balance",
	PAYMENT_RECEIPT_SAME_CUSTOMER:
		"Payment receipt already belongs to this customer",
	PAYMENT_RECEIPT_ALREADY_APPLIED:
		"Payment receipt is already applied to an invoice or a customer balance",
	PAYMENT_RECEIPT_UNVERIFIED:
		"Payment receipt is not yet confirmed with Safaricom",
	PAYMENT_RECEIPT_CONFLICTING:
		"Payment receipt has conflicting confirmations from Safaricom",
	EXTERNAL_REVERSAL_TRANSFER_NOT_MISSING:
		"A reversal of a chain payment needs a settled receipt that the recheck found missing from the chain",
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
	VAT_RELIEF_NOT_AVAILABLE:
		"VAT bad-debt relief is only available once on an UNCOLLECTIBLE accrual-basis invoice with unpaid VAT",
	REFUND_PROVIDER_REFERENCE_IN_USE:
		"Another refund already holds this provider reference",
	PAYMENT_METHOD_NOT_FOUND: "Payment method not found",
	PAYMENT_PROMPT_FAILED: "Payment prompt initiation failed",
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
	DUPLICATE_WEBHOOK_SECRET:
		"Another webhook endpoint already uses this signing key",
	DUPLICATE_WEBHOOK_URL: "A webhook endpoint with this URL already exists",
	INVALID_WEBHOOK_SECRET:
		"Webhook secret must be whsec_ plus base64 of 24 to 64 random bytes",
	INVALID_INSTANCE_SECRET:
		"The instance secret must be base64 or base64url of 24 to 64 random bytes, with or without the whsec_ prefix",
	SECRET_IN_OPTIONS:
		"createSenly options hold an unknown option, a secret or a URL with a user name or password; secrets belong in the environment",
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
	PRICE_NOT_ACTIVE: "Price is not active",
	PRICE_NOT_QUOTABLE: "Price cannot be quoted without a fixed unit amount",
	PRODUCT_TYPE_REQUIRED: "Product is missing a type",
	PRICE_TYPE_MISMATCH:
		"Agent commerce does not support mixed one-time and recurring quote items",
	CURRENCY_MISMATCH: "Agent commerce line items must share the same currency",
	CURRENCY_SWITCH_LIMIT_EXCEEDED:
		"This checkout session has reached the maximum number of currency switches",
	AGENT_COMMERCE_MODE_NOT_SUPPORTED:
		"Agent commerce currently supports one-time payment orders only",
	AGENT_IDENTITY_NOT_FOUND: "Agent identity not found",
	AGENT_IDENTITY_NOT_ACTIVE: "Agent identity is not active",
	COLLECTION_METHOD_NOT_AVAILABLE:
		"Automatic collection is not available for this currency",
	AGENT_AUTHORIZATION_POLICY_REQUIRED:
		"Agent commerce requires an authorization policy",
	AGENT_AUTHORIZATION_POLICY_INACTIVE: "Agent authorization policy is inactive",
	AGENT_POLICY_PROVIDER_NOT_ALLOWED:
		"Provider is not allowed by the agent authorization policy",
	AGENT_POLICY_MAX_AMOUNT_EXCEEDED:
		"Agent authorization policy max amount exceeded",
	AGENT_CURRENCY_NOT_AUTHORIZED:
		"Agent authorization policy does not authorize this currency",
	AGENT_ORDER_INVALID_STATE_TRANSITION:
		"Agent order cannot move to the requested status from its current status",
	REQUEST_ORIGIN_FORBIDDEN: "Request origin is not allowed",
	AGENT_AUTHORIZATION_POLICY_NOT_FOUND: "Agent authorization policy not found",
	AGENT_AUTHORIZATION_POLICY_MISMATCH:
		"Agent authorization policy does not belong to the agent identity",
	AGENT_QUOTE_NOT_FOUND: "Agent quote not found",
	AGENT_QUOTE_NOT_OPEN: "Agent quote is not open",
	AGENT_QUOTE_EXPIRED: "Agent quote has expired",
	AGENT_AUTHORIZATION_POLICY_UNAVAILABLE:
		"Agent authorization policy is unavailable for this agent",
	AGENT_ORDER_NOT_FOUND: "Agent order not found",
	AGENT_ORDER_APPROVAL_EXPIRED: "Agent order approval window has expired",
	AGENT_ORDER_APPROVAL_NOT_REQUIRED: "Agent order does not accept approvals",
	AGENT_ORDER_REJECTION_NOT_ALLOWED:
		"Agent order cannot be rejected in its current status",
	AGENT_ORDER_PAYMENT_METHOD_REQUIRED:
		"Agent order requires a payment method to create a checkout session",
	AGENT_ORDER_NOT_APPROVED: "Agent order is not approved",
	PAYMENT_METHOD_MISMATCH: "Payment method does not belong to the customer",
	AGENT_ORDER_PROVIDER_MISMATCH:
		"Payment method provider does not match the agent order provider",
	AGENT_ORDER_PAYMENT_IN_PROGRESS:
		"Agent order has an unsettled payment intent",
	AGENT_ORDER_PAYMENT_ALREADY_SUCCEEDED:
		"Agent order already has a succeeded payment intent",
	AGENT_ORDER_PAYMENT_CANCELLATION_UNVERIFIED:
		"Canceled payment intent may already have reached the provider",
	AGENT_ORDER_PAYMENT_REQUIRES_CANCELLATION:
		"Payment intent must be canceled before replacing the expired checkout session",
	STORAGE_NOT_CONFIGURED:
		"File downloads are not available: storage is not configured.",
	BENEFIT_FILE_NOT_FOUND: "This file is not available.",
	BENEFIT_FILE_FORBIDDEN: "Customer is not entitled to this file.",
	BENEFIT_NOT_FOUND: "Benefit not found",
	BENEFIT_NOT_FILE_DOWNLOADS:
		"Benefit is not a FILE_DOWNLOADS benefit; files attach only to downloadable benefits",
	UPLOAD_REQUEST_UNREADABLE: "Upload request could not be read.",
	UNSUPPORTED_MEDIA_TYPE: "Content-Type is not allowed for this endpoint",
	CONTENT_LENGTH_REQUIRED: "A Content-Length header is required for uploads.",
	BENEFIT_FILE_TOO_LARGE: "File exceeds the maximum upload size.",
	INVALID_MULTIPART_BODY:
		"Expected a multipart/form-data upload with a `file` field.",
	FILE_FIELD_REQUIRED: "Missing `file` field in the multipart upload.",
	BENEFIT_SLUG_CONFLICT: "A benefit with this slug already exists",
	BENEFIT_TYPE_IMMUTABLE: "A benefit's type cannot be changed",
	BENEFIT_SLUG_IMMUTABLE: "A benefit's slug cannot be changed",
	BENEFIT_INVALID_PROPERTIES:
		"Benefit properties are invalid for the benefit type",
	BENEFIT_HAS_ACTIVE_GRANTS: "Benefit has active grants and cannot be deleted",
	BENEFIT_ALREADY_ATTACHED: "Benefit is already attached to this product",
	BENEFIT_NOT_ATTACHED: "Benefit is not attached to this product",
	CHECKOUT_SESSION_CHANGED:
		"The checkout session's promotion code changed while the payment was starting; read the session again and pay.",
	CHECKOUT_SESSION_TRIAL_NOT_ALLOWED:
		"trial_period_days applies only to SUBSCRIPTION checkout sessions",
	CHECKOUT_SESSION_CUSTOMER_REQUIRED: "payment_method_id needs customer_id",
	LINE_ITEMS_REQUIRED: "At least one line item is required",
	PRICE_BILLING_INTERVAL_MISMATCH:
		"Every price in a SUBSCRIPTION checkout session needs the same billing interval",
	CHECKOUT_SESSION_NOT_FOUND: "Checkout session not found",
	CHECKOUT_SUBSCRIPTION_NOT_STARTABLE:
		"The subscription this checkout session started has ended unpaid; create a new checkout session.",
	SESSION_NOT_OPEN: "Checkout session is not open and cannot be expired",
	DISCOUNT_NOT_APPLICABLE:
		"This promotion code cannot be used on this checkout session.",
	PROMOTION_CODES_NOT_ALLOWED:
		"This checkout session does not accept promotion codes.",
	PAYMENT_IN_PROGRESS: "A payment for this checkout session is in progress.",
	CUSTOMER_ALREADY_EXISTS: "Customer with this ID already exists",
	EXTERNAL_ID_ALREADY_IN_USE:
		"This external ID is already in use by another customer",
	CUSTOMER_HAS_ACTIVE_SUBSCRIPTIONS:
		"Cannot delete a customer with subscriptions that have not ended. Cancel those subscriptions first.",
	DISCOUNT_CODE_TAKEN: "A discount with this code already exists",
	INVOICE_ITEM_NOT_FOUND: "Invoice item not found",
	INVOICE_NOT_FINALIZED: "Invoice is a draft and has no PDF.",
	SUBSCRIPTION_CUSTOMER_MISMATCH:
		"Subscription does not belong to the customer",
	INVOICE_NOT_DRAFT: "Invoice can only be updated in DRAFT status",
	INVOICE_NO_LINE_ITEMS:
		"Invoice has no line items. Add at least one before finalizing.",
	NO_PAYMENT_METHOD: "Invoice has no payment method to charge",
	PAYMENT_PROVIDER_NOT_SUPPORTED:
		"Payment provider is not supported for invoice STK push payments",
	LICENSE_KEY_ACTIVATION_LIMIT: "License key has reached its activation limit",
	LICENSE_KEY_NOT_FOUND: "License key not found",
	LICENSE_KEY_REVOKED_IMMUTABLE:
		"License key is revoked and can no longer be modified",
	LICENSE_KEY_ACTIVATION_NOT_FOUND: "Activation not found for this license key",
	PAYMENT_LINK_NOT_FOUND: "This payment link is invalid.",
	RECEIPT_NOT_AVAILABLE: "This invoice is not paid yet and has no receipt.",
	PHONE_NUMBER_REQUIRED: "A phone number is required to initiate payment.",
	INVOICE_CUSTOMER_MISMATCH: "Invoice belongs to another customer",
	INVOICE_NOT_OPEN: "Invoice is not open and accepts no payments",
	PAYMENT_AMOUNT_EXCEEDS_INVOICE_BALANCE:
		"Payment amount exceeds the amount due on the invoice",
	PAYMENT_INTENT_STATUS_CHANGED:
		"Payment intent status changed before the cancellation; retry cancellation",
	CALLBACK_SOURCE_IP_MISSING:
		"Could not determine the callback source IP. Set trustedIpHeaders in createSenly to the header the proxy or tunnel writes the client IP to, or set trustSocketAddress when the server is reached without a proxy and passes its connection to billing.handler. See https://senly.dev/docs/mpesa-callbacks#proxy-only-access",
	CALLBACK_SOURCE_IP_FORBIDDEN: "Callback source IP is not allowed",
	DARAJA_CALLBACK_TOKEN_INVALID: "Invalid or missing callback token",
	PAYMENT_METHOD_ALREADY_EXISTS:
		"A payment method with this phone number already exists for this customer",
	PAYMENT_METHOD_DEFAULT_CONFLICT:
		"This customer already has a default payment method",
	PAYMENT_METHOD_ALREADY_ATTACHED:
		"Payment method is already attached to the customer",
	PAYMENT_METHOD_ALREADY_DETACHED: "Payment method is already detached",
	PAYMENT_METHOD_IN_USE:
		"Payment method is the default payment method on an active subscription and cannot be detached",
	PRODUCT_NOT_ACTIVE: "Product is not active",
	PRICE_ALREADY_ARCHIVED: "Price is already archived",
	PRICE_AMOUNT_IMMUTABLE:
		"A price keeps the amount it holds in each currency once it is set",
	PRODUCT_NAME_TAKEN: "A product with this name already exists",
	PRODUCT_HAS_ACTIVE_PRICES:
		"Cannot delete an active product with active prices. Deactivate the product or all its prices first.",
	C2B_CONFIRMATION_INVOICE_MISSING:
		"Matched C2B confirmation is missing an invoice id.",
	INVALID_PROVIDER_STATE_TRANSITION:
		"Payment intent cannot be completed from its current state",
	REFUND_REVERSAL_UNCONFIRMED:
		"Refund failed after its reversal request reached M-PESA, and M-PESA has not yet confirmed through Transaction Status that the reversal failed",
	REFUND_PAYMENT_RETURNED_TO_BALANCE:
		"Payment was returned to the customer balance when its invoice was voided",
	REFUND_PAYMENT_INTENT_NOT_SUCCEEDED:
		"Payment intent is not SUCCEEDED and cannot be refunded",
	REFUND_PROVIDER_BALANCE_INSUFFICIENT:
		"The provider account that the refund debits held less than the refund amount at the last account balance read",
	REFUND_AMOUNT_EXCEEDS_PAYMENT:
		"Refund amount exceeds the refundable balance of the payment intent",
	REFUND_AMOUNT_OFF_STEP:
		"The refund amount must be a multiple of the provider's amount step, or the full refundable balance",
	REFUND_ALREADY_IN_FLIGHT:
		"A refund is already in flight for this payment intent",
	REFUND_NOT_FOUND: "Refund not found",
	REFUND_ALREADY_PROCESSING: "Refund can no longer be processed",
	REFUND_AWAITING_APPROVAL:
		"The refund is waiting for operator approval before a transfer can be attached",
	REFUND_NOT_AWAITING_APPROVAL:
		"The refund is not waiting for operator approval",
	REFUND_TRANSFER_REQUIRED:
		"A recorded refund needs the external transfer that sent it",
	REFUND_DESTINATION_REFUSED:
		"The refund destination is not an address a refund may be sent to",
	REFUND_DESTINATION_OVERRIDE_REQUIRED:
		"The refund destination is not the address that paid and needs destination_override",
	PAYMENT_RECEIPT_ALREADY_USED:
		"The transfer is already attached to another refund",
	PAYOUT_NOT_FOUND: "Payout not found",
	SPLIT_PAYOUT_NOT_FOUND: "Split payout not found",
	SPLIT_CALLBACK_URL_UNAVAILABLE:
		"The split payout callback base URL is missing or invalid",
	SPLIT_IDEMPOTENCY_KEY_CONFLICT:
		"The idempotency key was used for a different split payout request",
	SPLIT_INVALID_CALLBACK_TOKEN:
		"The callback token is invalid, expired or belongs to another split payout",
	PAYOUT_ALREADY_PROCESSING: "Payout can no longer be processed or canceled",
	PAYOUT_ALREADY_SUCCEEDED: "Payout has already succeeded",
	PAYOUT_ALREADY_FAILED: "Payout has already failed",
	PAYOUT_ALREADY_CANCELED: "Payout has been canceled",
	PAYOUT_NOT_PROCESSING: "Payout is not being processed",
	PAYOUT_RECIPIENT_CHANGED: "The payout recipient changed after authorization",
	PAYOUT_RECIPIENT_MISSING:
		"The customer has no phone number to receive the payout",
	PAYOUT_AMOUNT_OFF_STEP:
		"The payout amount must be a multiple of the provider's amount step",
	PAYOUT_PROVIDER_BALANCE_INSUFFICIENT:
		"The provider payout account held less than the payout amount at the last account balance read",
	PAYOUT_NOT_AUTHORIZED: "The payout authorization check refused this request",
	PAYOUT_AMOUNT_ABOVE_LIMIT:
		"The payout amount is above the largest single payout the merchant allows",
	PAYOUT_DAILY_LIMIT_EXCEEDED:
		"The payout would take the payouts created in the last 24 hours above the daily limit",
	PRICE_NOT_RECURRING:
		"Price has no recurring billing cadence. Subscription items require recurring or metered prices.",
	SUBSCRIPTION_ITEM_HAS_USAGE:
		"Subscription item has recorded usage and cannot be deleted",
	MISSING_SUBSCRIPTION_ID:
		"subscription_id is required when listing subscription items",
	SEAT_SUBSCRIPTION_NOT_ACTIVE:
		"Subscription is not active and cannot have seats assigned",
	SEAT_ALREADY_ASSIGNED: "Seat is already assigned to this subscription item",
	SEAT_CUSTOMER_ALREADY_ASSIGNED:
		"Customer already holds a seat on this subscription item",
	SEAT_NOT_FOUND: "Seat not found on this subscription item",
	SEAT_ALREADY_REVOKED: "Seat is already revoked",
	VALIDATION_ERROR: "The request failed validation",
	SUBSCRIPTION_ALREADY_CANCELED: "Cannot update a canceled subscription",
	PAYMENT_INITIATION_FAILED: "The payment prompt could not be queued.",
	TRIAL_END_IN_PAST: "trial_end must be in the future",
	PAYMENT_METHOD_REQUIRED:
		"payment_method_id is required when collection_method is CHARGE_AUTOMATICALLY, the customer has no default payment method and the subscription starts without a trial",
	DISCOUNT_NOT_ACTIVE: "Discount is not active",
	SUBSCRIPTION_NOT_TRIALING:
		"trial_end changes only while the subscription is TRIALING",
	DAYS_UNTIL_DUE_REQUIRED:
		"days_until_due is required when collection_method is SEND_INVOICE",
	RESUMES_AT_IN_PAST: "resumes_at must be in the future",
	WEBHOOK_DELIVERY_NOT_FOUND: "Webhook delivery not found",
	PAYMENT_LINK_PRICE_MIX:
		"A payment link sells either one-time prices or recurring and metered prices, not both.",
	PAYMENT_LINK_TRIAL_NOT_ALLOWED:
		"trial_period_days applies only to payment links with recurring or metered prices.",
	PAYMENT_LINK_INACTIVE:
		"This payment link is inactive and opens no new checkout sessions.",
	USAGE_ALERT_NOT_FOUND: "Usage alert not found",
	DATABASE_CONSTRAINT_VIOLATION: "The request violates a database constraint",
	REQUIRED_FIELD_MISSING: "A required field is missing",
	BENEFIT_GRANT_INVALID_PROPERTIES:
		"Credits benefit is missing meter_slug or units",
	BENEFIT_GRANT_METER_NOT_FOUND: "Meter for the credits benefit not found",
	BENEFIT_PORTAL_SESSION_EXPIRED: "This benefits link has expired.",
	BENEFIT_PORTAL_NOT_FOUND: "This benefits link is invalid.",
	BENEFIT_PORTAL_SESSION_NOT_FOUND: "Benefit portal session not found",
	BILLING_THRESHOLDS_NOT_SUPPORTED:
		"billing_thresholds cannot be used with a price that uses the VOLUME pricing model",
	USAGE_LIMIT_REACHED:
		"A usage alert caps usage for this period and this usage was refused",
	USAGE_ALERT_ITEM_NOT_METERED:
		"Subscription item has no meter and takes no usage records",
	METER_NOT_FOUND: "Meter not found",
	PAYMENT_METHOD_CHANGED:
		"Payment method changed before the operation finished; retrieve it and try again.",
	INVOICE_TOTAL_NEGATIVE: "This change would make the invoice total negative.",
	PRICE_HAS_ACTIVE_SUBSCRIPTIONS:
		"Price is used by a subscription, so its tiers cannot change",
	SEAT_QUANTITY_BELOW_ASSIGNED:
		"Quantity is below the seats assigned to this subscription item",
	SUBSCRIPTION_USAGE_INVOICE_PENDING:
		"The usage of the period before the last billing interval switch is not billed yet; switch the billing interval again after it is billed",
	SUBSCRIPTION_PERIOD_NOT_PAID:
		"The current period has an invoice that is not paid; collect, void or mark it uncollectible before switching the billing interval",
	LAST_ITEM:
		"Cannot delete the last item on a subscription. Cancel the subscription instead.",
	SEAT_LIMIT_REACHED:
		"Seat limit reached: every seat of the subscription item is assigned",
	METER_IN_USE:
		"Meter is used by a price, so its event_name, filter, aggregation and aggregation_property cannot change",
	NO_ACTIVE_METER: "No active meter accepts this event name",
	INVALID_METER_PROPERTY: "Event property must be a string or an integer",
	TIMESTAMP_IN_INVOICED_PERIOD:
		"Event timestamp falls before the open billing period, which is already invoiced",
	RECORDED_AT_IN_INVOICED_PERIOD:
		"recorded_at falls before the open billing period, which is already invoiced",
	LEDGER_GROUP_INVALID: "The ledger entries of a group are invalid",
	LEDGER_GROUP_UNBALANCED: "The ledger entries of a group do not balance",
	SEND_STATE_UNREADABLE:
		"The send state in provider_metadata is unreadable. Senly sent nothing.",
	PAYMENT_CAPABILITY_UNSUPPORTED:
		"Payment provider does not support this capability",
	PAYMENT_METHOD_INACTIVE:
		"This payment method is not available for this merchant right now. Another method can be chosen.",
	PAYMENT_PAYER_INVALID:
		"The payer details do not fit the chosen payment method",
	PAYMENT_METHOD_NOT_SUPPORTED_FOR_INVOICE:
		"The chosen payment method cannot pay an amount in this currency",
	PAYMENT_NETWORK_UNAVAILABLE:
		"The chosen payment network is not reachable right now. Another method can be chosen.",
	PAYMENT_RESERVATION_CAPACITY_EXHAUSTED:
		"All payment reservation slots for this amount are temporarily in use. Retry shortly or use a different amount.",
	DISCORD_BENEFIT_MISSING_GUILD_ID: "Discord benefit is missing guild_id",
	DISCORD_LINK_MISSING_TOKEN: "Discord OAuth link is missing an access token",
	DISCORD_LINK_EXPIRED:
		"Discord OAuth link has expired and no refresh token is stored",
	GITHUB_REPOSITORIES_UNAVAILABLE: "GitHub repositories could not be listed",
	GITHUB_BENEFIT_MISSING_REPO: "GitHub benefit is missing owner or repository",
	GITHUB_LINK_MISSING_USERNAME:
		"GitHub OAuth link is missing the customer login",
	INVALID_SCHEMA_VERSION: "The requested schema version doesn't exist",
	INVALID_SCHEMA: "The requested schema doesn't exist",
	REFUND_IN_PROGRESS:
		"Invoice has a refund in progress; void it after the refund ends.",
	CUSTOMER_PORTAL_SESSION_NOT_FOUND: "Customer portal session not found",
	CUSTOMER_PORTAL_SESSION_EXPIRED: "This customer portal link has expired.",
	INVOICE_NOT_PAYABLE: "Invoice cannot be paid in its current state",
	SUBSCRIPTION_NOT_CANCELING: "Subscription is not set to cancel",
	INVOICE_PAYMENT_AMOUNT_INVALID:
		"Payment amount is not valid for this invoice",
	IDEMPOTENCY_KEY_REQUIRED:
		"An idempotency key is required for this operation.",
	IDEMPOTENCY_KEY_REUSE:
		"This idempotency key was already used with a different request.",
	X402_PAYMENT_IDENTIFIER_REUSE:
		"This x402 payment identifier was already used on this resource with a different request.",
	X402_PAYMENT_REQUIRED:
		"This resource needs an x402 payment. Pay as the PAYMENT-REQUIRED header describes.",
	X402_PAYMENT_INVALID:
		"The x402 payment in the PAYMENT-SIGNATURE header is not valid for this resource.",
	X402_PAYMENT_REJECTED: "The x402 facilitator rejected this payment.",
	X402_PAYMENT_ALREADY_USED:
		"This x402 payment was already used for a delivered or different request.",
	X402_SETTLEMENT_UNCONFIRMED:
		"The x402 payment is not confirmed on chain yet, so the response was withheld.",
	X402_PRICE_NOT_SUPPORTED:
		"This price cannot be charged over x402. Use a one-off, untiered, tax-free price.",
	X402_PAYMENT_NOT_FOUND: "x402 payment not found",
	X402_PAYMENT_NOT_UNDELIVERED: "Only an UNDELIVERED x402 payment can be kept.",
	X402_PAYMENT_ALREADY_KEPT: "This x402 payment was already kept.",
	X402_PAYMENT_REFUNDED:
		"This x402 payment has a refund that did not fail, so it cannot be kept.",
	REFUND_X402_PAYMENT_KEPT:
		"This payment intent pays for a kept x402 payment, so it cannot be refunded.",
	IDEMPOTENCY_IN_PROGRESS:
		"A request with this idempotency key is already being processed.",
	IDEMPOTENCY_REQUEST_FAILED:
		"The original request with this idempotency key failed. Retry with a new idempotency key.",
	IDEMPOTENCY_RECORD_EXPIRED:
		"This idempotency record has expired. Retry with a new idempotency key.",
	IDEMPOTENCY_OWNERSHIP_LOST:
		"Idempotency ownership was taken over; this operation can no longer commit its result.",
	AGENT_COMMERCE_TRIAL_NOT_SUPPORTED:
		"An agent quote cannot start a price that has a trial period.",
	AGENT_ORDER_CANCELLATION_NOT_ALLOWED:
		"This agent order cannot be canceled in its current status.",
	AGENT_ORDER_TOTAL_CHANGED:
		"The live prices of this agent order no longer add up to its approved total.",
	BENEFIT_GRANT_NOT_FOUND: "Benefit grant not found",
	BENEFIT_GRANT_EXPIRY_IN_PAST: "expires_at must be in the future",
	BENEFIT_GRANT_ALREADY_GRANTED:
		"The customer already holds this benefit by hand.",
	BENEFIT_GRANT_ALREADY_REVOKED: "This benefit grant is already revoked.",
	BENEFIT_GRANT_NOT_GRANTED: "This benefit grant holds no access to revoke.",
	DISCOUNT_DUPLICATE: "Each discount can appear only once in the list",
	DISCOUNT_STACK_LIMIT_EXCEEDED:
		"More discounts were applied than the stacking limit allows.",
	INVOICE_ALREADY_PAID: "This invoice is already paid.",
	PAYMENT_LINK_ENDED:
		"This payment link is past its end date and opens no new checkout sessions.",
	PAYMENT_LINK_SOLD_OUT:
		"This payment link reached its purchase limit and opens no new checkout sessions.",
});
