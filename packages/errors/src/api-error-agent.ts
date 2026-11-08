import type { AgentGuidance, ErrorGuidance } from "./types";

const waitAgent = (waitSeconds: number): AgentGuidance => ({
	retry: "after_wait",
	wait_seconds: waitSeconds,
	needs_customer: false,
	instruction: `Wait ${waitSeconds} ${waitSeconds === 1 ? "second" : "seconds"}, then send the same request again.`,
});

/** The guidance for an HTTP 429 `RATE_LIMIT_EXCEEDED` that lifts after `waitSeconds`. */
export const rateLimitGuidance = (waitSeconds: number): ErrorGuidance => ({
	action:
		"Send fewer requests per minute, and wait the Retry-After seconds before the next one.",
	agent: waitAgent(waitSeconds),
});

/** The guidance for an HTTP 429 `PAYMENT_PROMPT_LIMIT_EXCEEDED` that lifts after `waitSeconds`. */
export const paymentPromptLimitGuidance = (
	waitSeconds: number,
): ErrorGuidance => ({
	action:
		"Hold further payment prompts for this phone and payment link until the Retry-After seconds pass.",
	agent: waitAgent(waitSeconds),
});

const unavailableAgent: AgentGuidance = {
	retry: "after_wait",
	wait_seconds: 30,
	needs_customer: false,
	instruction:
		"Wait 30 seconds, then send the same request again with the same Idempotency-Key.",
};

const newIdempotencyKey: ErrorGuidance = {
	action: "Send the request again with a new Idempotency-Key.",
	agent: {
		retry: "none",
		needs_customer: false,
		instruction: "Send the request again with a new Idempotency-Key header.",
	},
};

const refusal = (action: string, instruction: string): ErrorGuidance => ({
	action,
	agent: { retry: "none", needs_customer: false, instruction },
});

/** Why a checkout session refused a pay request; sent as `context.reason`. */
export const CHECKOUT_SESSION_NOT_PAYABLE_REASONS = [
	"expired",
	"complete",
	"not_open",
	"agent_order",
	"subscription_mode",
	"unsupported_price",
	"nothing_due",
] as const;

export type CheckoutSessionNotPayableReason =
	(typeof CHECKOUT_SESSION_NOT_PAYABLE_REASONS)[number];

const NEW_CHECKOUT_SESSION_ACTION =
	"Create a new checkout session and share its link.";

const CHECKOUT_SESSION_NOT_PAYABLE_GUIDANCE: Record<
	Exclude<CheckoutSessionNotPayableReason, "expired">,
	ErrorGuidance
> = {
	complete: refusal(
		"Show the checkout session as paid; no further payment is needed.",
		"Do not pay again; this checkout session is already paid, and GET /checkout/sessions/:id shows its payment.",
	),
	not_open: refusal(
		NEW_CHECKOUT_SESSION_ACTION,
		"Create a new checkout session; this one is no longer open.",
	),
	agent_order: refusal(
		"Pay this session through its agent order, not its public link.",
		"Do not pay this session through its public link; POST /agents/orders/:id/checkout_session charges the order's saved payment method.",
	),
	subscription_mode: refusal(
		"Start the subscription with POST /subscriptions instead of the public pay link.",
		"Do not pay this session through its public link; start the subscription with POST /subscriptions instead.",
	),
	unsupported_price: refusal(
		"Build checkout sessions for the public pay link from one-time KES prices only.",
		"Create a new checkout session with one-time KES prices only.",
	),
	nothing_due: refusal(
		"Skip the payment prompt; this checkout session totals KES 0.",
		"Do not send a payment prompt; this checkout session totals KES 0.",
	),
};

/** The guidance for a `CHECKOUT_SESSION_NOT_PAYABLE` refusal; an expired session names its expiry time. */
export const checkoutSessionNotPayableGuidance = (
	refused:
		| { reason: "expired"; expiredAt: Date }
		| { reason: Exclude<CheckoutSessionNotPayableReason, "expired"> },
): ErrorGuidance =>
	refused.reason === "expired"
		? refusal(
				NEW_CHECKOUT_SESSION_ACTION,
				`Create a new checkout session; this one expired at ${refused.expiredAt.toISOString()}.`,
			)
		: CHECKOUT_SESSION_NOT_PAYABLE_GUIDANCE[refused.reason];

/** Why a payment link refused a request; sent as `context.reason`. */
export const PAY_LINK_UNAVAILABLE_REASONS = [
	"paid",
	"void",
	"draft",
	"nothing_due",
] as const;

export type PayLinkUnavailableReason =
	(typeof PAY_LINK_UNAVAILABLE_REASONS)[number];

const NEW_INVOICE_ACTION =
	"Create a new invoice for any amount still owed and share its payment link.";

const PAY_LINK_UNAVAILABLE_GUIDANCE: Record<
	PayLinkUnavailableReason,
	ErrorGuidance
> = {
	paid: refusal(
		"Show the invoice as paid; no further payment is needed.",
		"Do not pay again; this invoice is already paid.",
	),
	void: refusal(
		NEW_INVOICE_ACTION,
		"Do not pay this link; the invoice is void, so create a new invoice with POST /invoices for any amount still owed.",
	),
	draft: refusal(
		"Finalize the invoice before sharing its payment link.",
		"Finalize the invoice with POST /invoices/:id/finalize, then send the pay request again.",
	),
	nothing_due: refusal(
		"Skip the payment prompt; this invoice has nothing due.",
		"Do not send a payment prompt; this invoice has nothing due.",
	),
};

/** The guidance for a payment link refused with `PAYMENT_LINK_UNAVAILABLE` or `INVOICE_NOT_PAYABLE`. */
export const payLinkUnavailableGuidance = (
	reason: PayLinkUnavailableReason,
): ErrorGuidance => PAY_LINK_UNAVAILABLE_GUIDANCE[reason];

const PROMPT_PENDING_ACTION =
	"Wait for the payment on the other phone to finish, then start a new payment only if that one failed.";

/** The guidance for a checkout pay from a second phone while the first phone's prompt is still open. */
export const CHECKOUT_PROMPT_PENDING_GUIDANCE: ErrorGuidance = refusal(
	PROMPT_PENDING_ACTION,
	"Poll GET /checkout/sessions/public/:token until payment.status is SUCCEEDED, FAILED or CANCELED; pay again only after FAILED or CANCELED.",
);

/** The guidance for a payment link pay from a second phone while the first phone's prompt is still open. */
export const PAY_LINK_PROMPT_PENDING_GUIDANCE: ErrorGuidance = {
	action: PROMPT_PENDING_ACTION,
	agent: {
		retry: "after_wait",
		wait_seconds: 60,
		needs_customer: false,
		instruction:
			"Wait 60 seconds, then send the same request again unless GET /pay/:token/status shows paid true.",
	},
};

/** The action and agent block for HTTP API error codes that have a next step. */
export const API_ERROR_GUIDANCE: Readonly<Record<string, ErrorGuidance>> = {
	RATE_LIMIT_EXCEEDED: rateLimitGuidance(60),
	SERVICE_UNAVAILABLE: {
		action:
			"Retry the request after a short wait with the same Idempotency-Key; if it keeps failing, check that Redis and the payment queues are running.",
		agent: unavailableAgent,
	},
	DATABASE_UNAVAILABLE: {
		action:
			"Retry the request after a short wait with the same Idempotency-Key; if it keeps failing, check the database connection.",
		agent: unavailableAgent,
	},
	DATABASE_TRANSACTIONS_REQUIRED: refusal(
		"When context.missing is adapter_transactions, remove transaction: false from the database option in createSenly; when it is async_local_storage, run the server on Node.js 24 or later. Then restart the server.",
		"Do not retry; report the request_id to the app's engineers.",
	),
	INTERNAL_SERVER_ERROR: refusal(
		"Find the request_id in the server log and fix the error recorded there.",
		"Do not repeat the request; report its request_id to the app's engineers.",
	),
	VALIDATION_ERROR: refusal(
		"Correct the field named in param, and every field listed in errors, before sending the request again.",
		"Do not repeat the request as sent; correct the value named in param, then send it again.",
	),
	INVALID_CURSOR: refusal(
		"Page with starting_after or ending_before set to an id from a page this list returned, or leave both out to read the first page.",
		"Do not resend this cursor; send the request again without starting_after and ending_before to read the first page.",
	),
	INVALID_TIME_ZONE: refusal(
		"Send an IANA time zone name such as Africa/Nairobi or Europe/London, or null to use the default zone.",
		'Do not resend this value; send an IANA time zone name from Intl.supportedValuesOf("timeZone").',
	),
	INVALID_JSON: refusal(
		"Send the request body as valid JSON with the Content-Type application/json.",
		"Do not resend this body; send a valid JSON body instead.",
	),
	REQUEST_BODY_TOO_LARGE: refusal(
		"Keep request bodies under 1 MB, and upload files through POST /benefits/:id/files.",
		"Do not resend this body; send a body under 1 MB, or upload files through POST /benefits/:id/files.",
	),
	STARTUP_FAILED: refusal(
		"Read the startup error in the server log, fix the configuration it names, then restart the server.",
		"Do not retry; read the server log for the startup error, fix the configuration it names, then restart the server.",
	),
	IDEMPOTENCY_KEY_REQUIRED: refusal(
		"Send an Idempotency-Key header with this request.",
		"Send the request again with an Idempotency-Key header.",
	),
	IDEMPOTENCY_KEY_TOO_LONG: refusal(
		"Generate Idempotency-Key values of at most 255 characters, such as a UUID.",
		"Send the request again with an Idempotency-Key of at most 255 characters, such as a new UUID.",
	),
	IDEMPOTENCY_KEY_REUSE: refusal(
		"Generate a new Idempotency-Key for each distinct request.",
		"Send this request with a new Idempotency-Key header; the old key belongs to a different request.",
	),
	IDEMPOTENCY_IN_PROGRESS: {
		action:
			"Wait for the first request with this Idempotency-Key to finish before sending it again.",
		agent: {
			retry: "after_wait",
			wait_seconds: 5,
			needs_customer: false,
			instruction:
				"Wait 5 seconds, then send the same request with the same Idempotency-Key.",
		},
	},
	IDEMPOTENCY_REQUEST_FAILED: newIdempotencyKey,
	IDEMPOTENCY_RECORD_EXPIRED: newIdempotencyKey,
	PAYMENT_INTENT_ALREADY_PROCESSING: refusal(
		"Wait for the payment intent to reach a final state before charging again.",
		"Check GET /payment_intents/:id until it reaches a final state; never charge again while PROCESSING.",
	),
	REFUND_REVERSAL_UNCONFIRMED: {
		action:
			"Wait for the M-PESA Transaction Status check this refusal queued, then cancel or retry the refund again; GET /refunds/:id shows provider_metadata.reversal_failure_confirmed_at_ms once M-PESA confirms the failure.",
		agent: {
			retry: "after_wait",
			wait_seconds: 300,
			needs_customer: false,
			instruction:
				"Wait 5 minutes, then send the same request again; never create another refund for this payment while the request is refused.",
		},
	},
	PAYMENT_AMOUNT_EXCEEDS_LIMIT: refusal(
		"Collect at most KES 250,000 per payment; split a larger invoice into several invoices or collect it outside M-PESA.",
		"Do not retry this amount; create payments of at most KES 250,000 (context.limit minor units) each.",
	),
	TIMESTAMP_IN_FUTURE: refusal(
		"Send the time the usage happened as the event timestamp, at most 5 minutes after the server's current time.",
		"Do not resend this event as is; set timestamp to the time the usage happened, then send it again.",
	),
	TIMESTAMP_TOO_OLD: refusal(
		"Send meter events within 35 days of the usage they record.",
		"Do not resend this event; usage older than 35 days is no longer accepted as a meter event.",
	),
	METER_EVENT_CANCEL_WINDOW_CLOSED: refusal(
		"Leave this event in place; correct its usage with a refund through POST /refunds after it is billed, or with meter credits for the customer.",
		"Do not retry; a meter event can be canceled only within 24 hours of being recorded (context.created_at).",
	),
	METER_EVENT_PERIOD_INVOICED: refusal(
		"Leave this event in place; correct its billed usage with a refund through POST /refunds or with meter credits for the customer.",
		"Do not retry; the billing period of this event on the subscription named in context.subscription_id is already invoiced.",
	),
	METER_ALREADY_SUBSCRIBED: refusal(
		"Add the metered price to the subscription named in context.subscription_id, or cancel that subscription first; to bill one customer's usage on several subscriptions, set metering.allowSharedMeterSubscriptions: true in createSenly.",
		"Do not retry; add the metered price to the subscription named in context.subscription_id instead of creating another subscription on the same meter.",
	),
	METER_INACTIVE: refusal(
		"Use a price whose meter is active, or set active: true on the meter named in context.meter_id with PUT /meters/:id before sending the request again.",
		"Do not retry as is; use a price whose meter is active, or reactivate the meter named in context.meter_id first.",
	),
	PRICE_TIERS_INCOMPLETE: refusal(
		"Add tiers ending in a tier with up_to null to the price named in context.price_id with POST /prices/:price_id/tiers before sending the request again.",
		"Do not retry as is; give the price named in context.price_id a tier set ending in up_to null first, or use another price.",
	),
	SUBSCRIPTION_PERIOD_PENDING_RENEWAL: {
		action:
			"Send the request again once GET /subscriptions/:id for the subscription named in context.subscription_id shows a current_period_end in the future.",
		agent: {
			retry: "after_wait",
			needs_customer: false,
			instruction:
				"Wait until GET /subscriptions/:id shows a current_period_end in the future, then send the same request again.",
		},
	},
	SUBSCRIPTION_ITEM_DUPLICATE_PRICE: refusal(
		"Raise the quantity of the existing item on the price named in context.price_id instead of adding a second item on it.",
		"Do not retry; raise the quantity of the subscription's existing item on the price named in context.price_id.",
	),
	USAGE_RECORD_ON_METERED_PRICE: refusal(
		"Send this usage as a meter event with POST /meter_events for the price's meter.",
		"Do not retry as a usage record; send this usage with POST /meter_events for the meter named in context.meter_id.",
	),
	INVOICE_ITEM_USAGE_PERIOD_FIXED: refusal(
		"Leave invoice_period_start and invoice_period_end out of the request, or add a separate invoice item with POST /invoice_line_items for the adjustment.",
		"Do not retry with a new period; send the other fields alone, or create a separate invoice item for the adjustment.",
	),
	USAGE_AGGREGATION_NEEDS_METER: refusal(
		"Use COUNT, SUM, MAX, MIN, AVG, LAST_DURING_PERIOD or LAST_EVER on a price billed from usage records, or bill unique values through a meter with a metered price.",
		"Do not retry as is; set usage_aggregation to COUNT, SUM, MAX, MIN, AVG, LAST_DURING_PERIOD or LAST_EVER, or create a METERED price with the meter_id of a UNIQUE_COUNT meter.",
	),
	WEBHOOK_DELIVERY_IN_PROGRESS: {
		action:
			"Wait for the current attempt to finish, then replay the webhook delivery only if GET /webhook-deliveries/:id shows FAILED.",
		agent: {
			retry: "after_wait",
			wait_seconds: 30,
			needs_customer: false,
			instruction:
				"Wait 30 seconds, then replay the delivery only if GET /webhook-deliveries/:id shows status FAILED.",
		},
	},
	WEBHOOK_ENDPOINT_SECRET_SHARED: refusal(
		"Generate an endpoint secret with POST /webhook-endpoints/:id/rotate_secret; the endpoint signs with SENLY_WEBHOOK_SECRET until then.",
		"Do not retry; call POST /webhook-endpoints/:id/rotate_secret first, then read the secret again.",
	),
	INVALID_WEBHOOK_SECRET: refusal(
		"Send a secret of the form whsec_ plus base64 of 24 to 64 random bytes, or omit secret.",
		"Do not resend this request as is; send a valid whsec_ secret, or omit secret.",
	),
	INVALID_INSTANCE_WEBHOOK_SECRET: refusal(
		"Set the secret named in details.source to base64 or base64url of 24 to 64 random bytes, such as the output of openssl rand -hex 32, then restart the server; endpoints with their own secret then need rotate_secret.",
		"Do not retry; report the webhook secret named in details.source to the app's engineers.",
	),
	WEBHOOK_ENDPOINT_SECRET_UNREADABLE: refusal(
		"Replace the secret with POST /webhook-endpoints/:id/rotate_secret, or send shared: true to sign with SENLY_WEBHOOK_SECRET; the stored secret was sealed under an earlier SENLY_WEBHOOK_SECRET.",
		"Do not retry; rotate the secret with POST /webhook-endpoints/:id/rotate_secret, then read the new secret with GET /webhook-endpoints/:id/secret.",
	),
	WEBHOOK_ENDPOINT_DISABLED: refusal(
		"Enable the endpoint with PUT /webhook-endpoints/:id { is_active: true }, then replay the delivery.",
		"Do not retry; enable the endpoint with PUT /webhook-endpoints/:id and is_active: true, then replay the delivery.",
	),
	WEBHOOK_DELIVERY_PAYLOAD_REDACTED: refusal(
		"Read the current object with GET on context.object_type and context.object_id; payloads older than retention.webhookPayloadDays are removed.",
		"Do not retry; read the current object named in context.object_type and context.object_id instead of the removed payload.",
	),
	TEST_CLOCKS_DISABLED: refusal(
		"Set testClocks: true in createSenly and run the app with NODE_ENV=development.",
		"Do not retry; set testClocks: true in createSenly and NODE_ENV=development, then send the request again.",
	),
	DISCOUNT_NOT_STARTED: refusal(
		"Attach the discount on or after its starts_at time, or send the request without discount_id.",
		"Do not resend this discount_id before its starts_at time; send the request without discount_id or with a discount that has started.",
	),
	DISCOUNT_EXPIRED: refusal(
		"Attach a discount whose expires_at is in the future, or send the request without discount_id.",
		"Do not resend this discount_id; send the request without discount_id or with a discount that has not expired.",
	),
	DISCOUNT_MAX_USES_REACHED: refusal(
		"Attach a different discount, or send the request without discount_id.",
		"Do not resend this discount_id; send the request without discount_id or with a different discount.",
	),
	DISCOUNT_CUSTOMER_LIMIT_REACHED: refusal(
		"Attach a different discount for this customer, or send the request without discount_id.",
		"Do not resend this discount_id for this customer; send the request without discount_id or with a different discount.",
	),
	DARAJA_C2B_VERIFICATION_UNAVAILABLE: refusal(
		"Set DARAJA_PULL_NOMINATED_NUMBER for Pull, or DARAJA_INITIATOR_NAME with DARAJA_SECURITY_CREDENTIAL or DARAJA_INITIATOR_PASSWORD for Transaction Status, then restart the server; until then paybill payments are stored as unmatched receipts.",
		"Do not retry; configure Pull or the Transaction Status initiator, restart the server, then match the unverified paybill receipts.",
	),
	PROVIDER_CALLBACK_NOT_FOUND: refusal(
		"List provider callbacks with GET /provider_callbacks to find the id.",
		"Do not retry this id; list provider callbacks with GET /provider_callbacks and use an id from that list.",
	),
	INVALID_DUNNING_CONFIG: refusal(
		"Set the dunning field named in details.field to a value in details.allowed in createSenly, then restart the server.",
		"Do not retry; report the dunning field in details.field to the app's engineers.",
	),
};
