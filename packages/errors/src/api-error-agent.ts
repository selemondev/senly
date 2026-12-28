import type { PAYMENT_REFUSAL_MESSAGES } from "@senly/shared";

import type { AgentGuidance, ErrorGuidance } from "./types";

const waitAgent = (waitSeconds: number): AgentGuidance => {
	if (!Number.isSafeInteger(waitSeconds) || waitSeconds <= 0)
		throw new RangeError("Expected a positive whole number of seconds.");
	return {
		retry: "after_wait",
		wait_seconds: waitSeconds,
		needs_customer: false,
		instruction: `Wait ${waitSeconds} ${waitSeconds === 1 ? "second" : "seconds"}, then send the same request again.`,
	};
};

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

/** The guidance for an HTTP 429 `CALLBACK_RATE_LIMITED` that lifts after `waitSeconds`. */
export const callbackRateLimitGuidance = (
	waitSeconds: number,
): ErrorGuidance => ({
	action:
		"Find the rejected provider callbacks from this source in the server log and fix their cause; the source is accepted again after the Retry-After seconds.",
	agent: {
		...waitAgent(waitSeconds),
		instruction: `Wait ${waitSeconds} ${waitSeconds === 1 ? "second" : "seconds"}, then send the callback again.`,
	},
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

const waitThen = (
	action: string,
	waitSeconds: number,
	instruction: string,
): ErrorGuidance => ({
	action,
	agent: {
		retry: "after_wait",
		wait_seconds: waitSeconds,
		needs_customer: false,
		instruction: `Wait ${waitSeconds} seconds, then ${instruction}`,
	},
});

const customerRefusal = (
	action: string,
	instruction: string,
): ErrorGuidance => ({
	action,
	agent: { retry: "none", needs_customer: true, instruction },
});

const notFound = (noun: string, listPath: string): ErrorGuidance =>
	refusal(
		`List ${noun} with GET ${listPath} to find the right id.`,
		`Do not retry this id; list ${noun} with GET ${listPath} and use an id from that list.`,
	);

const invalidValue = (field: string, rule: string): ErrorGuidance =>
	refusal(
		`Send ${field} as ${rule}.`,
		`Do not resend this value; set ${field} to ${rule}, then send the request again.`,
	);

const serverFault = (action: string): ErrorGuidance =>
	refusal(
		action,
		"Do not retry; report the request_id to the app's engineers.",
	);

const settled = (action: string, readPath: string): ErrorGuidance =>
	refusal(
		action,
		`Do not retry; read the current status with GET ${readPath} and take the step it allows.`,
	);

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
		"Show the checkout session as complete. No further payment is needed.",
		"Do not pay again. Use GET /checkout/sessions/:id to check the completed session.",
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
		"Build checkout sessions for the public pay link from one-time prices in PAYMENT mode or recurring/metered prices in SUBSCRIPTION mode.",
		"Create a new checkout session whose price types match its mode.",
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

const PAYMENT_METHOD_INACTIVE_INSTRUCTION =
	"Do not retry; this payment method stays unavailable until the merchant fixes the provider settings and restarts the server.";

/** The guidance for a `PAYMENT_METHOD_INACTIVE` refusal; each reason names a code and the variable or package it concerns, never a value. */
export const paymentMethodInactiveGuidance = (
	provider: string,
	reasons: readonly string[],
): ErrorGuidance =>
	customerRefusal(
		`${provider} is inactive on this server: ${reasons.join(" | ")}. Set or fix each named setting, then restart the server.`,
		PAYMENT_METHOD_INACTIVE_INSTRUCTION,
	);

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
			"Wait 60 seconds, then send the same request again unless GET /pay/:token/attempt shows stage succeeded.",
	},
};

const paymentRefusals = {
	BALANCE_UNAVAILABLE: refusal(
		"Choose a provider that supports balance requests.",
		"Do not retry this balance request with the same provider.",
	),
	DESTINATION_CHECK_FAILED: refusal(
		"Check the refund destination against the original payment.",
		"Stop the refund until the provider verifies the destination.",
	),
	DESTINATION_CHECK_UNAVAILABLE: refusal(
		"Check whether the provider supports refund destination checks.",
		"Do not send a refund to an unverified destination.",
	),
	PAYMENT_OPTION_UNAVAILABLE: customerRefusal(
		"Refresh the checkout and show the available payment options.",
		"Wait for a new payment selection before submitting the payment.",
	),
	PAYOUT_UNAVAILABLE: refusal(
		"Check the payout options for this currency.",
		"Do not retry the payout with the unavailable option.",
	),
	PROVIDER_REFUSED: refusal(
		"Check the provider result and the current payment status.",
		"Check the payment status before starting another attempt.",
	),
	REFUND_AMOUNT_OFF_STEP: refusal(
		"Choose a refund amount the provider can send without rounding.",
		"Ask for a valid refund amount. Do not round up or change the amount without approval.",
	),
	REFUND_MISMATCH: refusal(
		"Check the currency and refundable amount of the original payment.",
		"Correct the refund details before submitting a new request.",
	),
	REFUND_UNAVAILABLE: refusal(
		"Check whether the original payment supports refunds.",
		"Do not retry this refund through the same payment provider.",
	),
} satisfies Record<keyof typeof PAYMENT_REFUSAL_MESSAGES, ErrorGuidance>;

/** Guidance entries indexed by HTTP API error code. */
export interface ApiErrorGuidanceMap {
	readonly [code: string]: ErrorGuidance;
}

/** The action and agent block for HTTP API error codes that have a next step. */
export const API_ERROR_GUIDANCE: ApiErrorGuidanceMap = {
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
	DATABASE_LOCK_CONFLICT: {
		action:
			"Retry the request after 5 seconds with the same Idempotency-Key; if it keeps failing, find the requests or jobs that change the same customer, subscription or invoice at the same time.",
		agent: {
			retry: "after_wait",
			wait_seconds: 5,
			needs_customer: false,
			instruction:
				"Wait 5 seconds, then send the same request again with the same Idempotency-Key.",
		},
	},
	DATABASE_TRANSACTIONS_REQUIRED: refusal(
		"When context.missing is adapter_transactions, remove transaction: false from the database option in createSenly; when it is async_local_storage, run the server on Node.js 24 or later. Then restart the server.",
		"Do not retry; report the request_id to the app's engineers.",
	),
	SCHEMA_VERSION_MISMATCH: waitThen(
		"Run senly migrate with this build, or deploy the build whose schema version matches the database, then send the request again.",
		30,
		"send the same request again with the same Idempotency-Key.",
	),
	SCHEMA_MIGRATING: waitThen(
		"Let senly migrate finish, or run it again if it stopped, then send the request again.",
		30,
		"send the same request again with the same Idempotency-Key.",
	),
	SCHEMA_NOT_MIGRATED: waitThen(
		"Run npx @senly/cli migrate against this database with this build, then send the request again.",
		60,
		"send the same request again with the same Idempotency-Key.",
	),
	INSTANCE_MODE_CHANGED: waitThen(
		"Start the server with the payment credentials of the mode named in context.stored_mode, or point it at a database created for context.running_mode, then send the request again.",
		60,
		"send the same request again with the same Idempotency-Key.",
	),
	RECEIVING_ACCOUNT_CHANGED: waitThen(
		"Restart the server with the pinned receiving account for this network, or accept the new account before restarting, then send the request again.",
		60,
		"send the same request again with the same Idempotency-Key.",
	),
	OPERATOR_ACTOR_INVALID: refusal(
		"Send actor as a trimmed 3 to 64 character operator identifier that does not start with studio:.",
		"Do not resend this actor value; supply a valid operator actor identifier.",
	),
	OPERATOR_APPROVAL_NOT_FOUND: refusal(
		"Check the operator approval id with GET /operator_approvals before retrying.",
		"Do not retry with this approval id.",
	),
	OPERATOR_APPROVAL_NOT_PENDING: refusal(
		"Read the operator approval with GET /operator_approvals/:id to inspect its final status.",
		"Do not approve or cancel an operator approval that is already decided.",
	),
	OPERATOR_APPROVAL_SELF_TOO_EARLY: refusal(
		"Have a different operator approve the request now, or wait until self_approve_after (24 hours after request) before self-approving.",
		"Do not retry self-approval before self_approve_after; ask another operator to approve instead.",
	),
	OPERATOR_APPROVAL_SECOND_ACTOR_REQUIRED: refusal(
		"Have a different operator approve the request; a buyer_claim approval never accepts the requester's own approval.",
		"Do not retry approval as the requesting actor, even after self_approve_after; ask another operator to approve instead.",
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
	INVALID_DUNNING_OVERRIDE: refusal(
		"Send the dunning field named in param with a value in details.allowed, or leave it out to inherit the instance setting.",
		"Do not resend this value; correct the dunning field named in param to a value in details.allowed, then send it again.",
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
	X402_PAYMENT_IDENTIFIER_REUSE: refusal(
		"Generate a new x402 payment identifier for each distinct paid request to a resource.",
		"Sign a new payment with a new payment identifier; the old identifier belongs to a different request on this resource.",
	),
	X402_PAYMENT_REQUIRED: refusal(
		"Pay for this resource with x402 as the PAYMENT-REQUIRED header describes.",
		"Read the PAYMENT-REQUIRED header, sign one of its accepts entries, and send the request again with a PAYMENT-SIGNATURE header.",
	),
	X402_PAYMENT_INVALID: refusal(
		"Sign a new payment that matches the PAYMENT-REQUIRED header, with validBefore between 5 and 120 seconds from now.",
		"Do not resend this payment; sign a new one for the amount, asset, network and payTo in the PAYMENT-REQUIRED header, valid now and expiring within 120 seconds.",
	),
	X402_PAYMENT_REJECTED: refusal(
		"Check the payer's balance and signature, then sign a new payment.",
		"Do not resend this payment; check the payer's token balance and the signing key, then sign a new payment.",
	),
	X402_PAYMENT_ALREADY_USED: refusal(
		"Sign a new payment with a new nonce for each paid request.",
		"Do not resend this payment; sign a new payment with a new nonce for this request.",
	),
	X402_SETTLEMENT_UNCONFIRMED: waitThen(
		"Send the same request with the same PAYMENT-SIGNATURE header after a short wait; the payment is charged at most once.",
		5,
		"send the same request with the same PAYMENT-SIGNATURE header. Do not sign a new payment.",
	),
	X402_PRICE_NOT_SUPPORTED: refusal(
		"Protect the route with a one-off, untiered, tax-free price that has an amount in the payment asset's currency.",
		"Do not retry; this route's price cannot be paid over x402. Report the request_id to the app's engineers.",
	),
	X402_PAYMENT_NOT_FOUND: refusal(
		"Use the x402_payment id from the x402_payment.undelivered event.",
		"Do not retry this id; read the x402_payment id from the x402_payment.undelivered event and use it.",
	),
	X402_PAYMENT_NOT_UNDELIVERED: refusal(
		"Keep only a payment whose x402_payment.undelivered event was sent; a delivered payment is already booked as revenue.",
		"Do not retry; only an UNDELIVERED x402 payment can be kept.",
	),
	X402_PAYMENT_ALREADY_KEPT: refusal(
		"Nothing to do; this payment was already kept and booked as revenue.",
		"Do not retry; the payment was already kept.",
	),
	X402_PAYMENT_REFUNDED: refusal(
		"Wait for the refund named in the error to fail, or cancel it, then keep the payment.",
		"Do not retry while the refund named in context.refund_id is pending, processing or succeeded; check it with GET /refunds/:id.",
	),
	REFUND_X402_PAYMENT_KEPT: refusal(
		"Do not refund this payment; the merchant kept it after its response was not delivered.",
		"Do not retry; a kept x402 payment cannot be refunded.",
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
	INVOICE_PAYMENT_AMOUNT_INVALID: refusal(
		"Send an amount in whole shillings between the minimum and the invoice's amount_due, or omit amount to pay the whole invoice.",
		"Do not resend this amount; read context.reason, context.amount_due and context.minimum, then send a whole-shilling amount in that range or omit amount.",
	),
	PAYMENT_INTENT_ALREADY_PROCESSING: refusal(
		"Wait for the payment intent to reach a final state before charging again.",
		"Check GET /payment_intents/:id until it reaches a final state; never charge again while PROCESSING.",
	),
	REFUND_REVERSAL_UNCONFIRMED: {
		action:
			"Wait for the provider status check, then send the request again; GET /refunds/:id shows provider_metadata.reversal_failure_confirmed_at_ms once the provider confirms the failure.",
		agent: {
			retry: "after_wait",
			wait_seconds: 300,
			needs_customer: false,
			instruction:
				"Wait 5 minutes, then send the same request again; never create another refund for this payment while the request is refused.",
		},
	},
	BETTER_AUTH_EMAIL_NOT_VERIFIED: refusal(
		"Have the app's Better Auth setup verify the user's email address before calling /better-auth/customer/resolve; an unverified email never links to an existing customer.",
		"Do not retry this request; link the customer only after Better Auth reports the session email as verified.",
	),
	PAYMENT_INTENT_AMOUNT_STALE: refusal(
		"Retrieve the invoice and create or confirm a payment intent for its current amount_due.",
		"Do not confirm this payment intent again; GET /invoices/:id, then pay context.amount_due with POST /invoices/:id/pay.",
	),
	PAYMENT_AMOUNT_EXCEEDS_LIMIT: refusal(
		"Collect at most the payment method's maximum per payment; split a larger invoice into several invoices or collect it on another payment method.",
		"Do not retry this amount; create payments of at most context.limit minor units each.",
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
	USAGE_RECORD_CANCEL_WINDOW_CLOSED: refusal(
		"Leave this record in place; correct its billed usage with a refund through POST /refunds after it is billed, or record the corrected reading as a new usage record.",
		"Do not retry; a usage record can be canceled only within 24 hours of being recorded (context.created_at).",
	),
	USAGE_RECORD_PERIOD_INVOICED: refusal(
		"Leave this record in place; correct its billed usage with a refund through POST /refunds.",
		"Do not retry; the billing period of this record on the subscription named in context.subscription_id is already invoiced.",
	),
	USAGE_LIMIT_REACHED: refusal(
		"Gate the metered feature while GET /customers/:id/state lists the meter as blocked in usage_limits; raise the usage alert's limit or delete the alert to accept more usage this period.",
		"Do not resend this usage; it stays refused until the usage alert's limit rises, the alert is deleted, or the next period starts.",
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
	SUBSCRIPTION_PERIOD_PENDING_RENEWAL: waitThen(
		"Send the request again once GET /subscriptions/:id for the subscription named in context.subscription_id shows a current_period_end in the future.",
		60,
		"Wait 60 seconds until GET /subscriptions/:id shows a current_period_end in the future, then send the same request again.",
	),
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
	INVOICE_ITEM_AMOUNT_REQUIRED: refusal(
		"Send quantity and unit_amount together with price_id; the invoice item bills usage or tiered pricing.",
		"Do not retry with price_id alone; send quantity and unit_amount together with price_id.",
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
	INVALID_WEBHOOK_SECRET: refusal(
		"Send a secret of the form whsec_ plus base64 of 24 to 64 random bytes, or omit secret.",
		"Do not resend this request as is; send a valid whsec_ secret, or omit secret.",
	),
	INVALID_INSTANCE_SECRET: refusal(
		"Set the secret named in details.source to base64 or base64url of 24 to 64 random bytes, such as the output of openssl rand -hex 32, then restart the server; endpoints with their own secret then need rotate_secret.",
		"Do not retry; report the instance secret named in details.source to the app's engineers.",
	),
	SECRET_IN_OPTIONS: refusal(
		"Remove the option named in details.path from createSenly, set each variable named in details.env (one name or a list) in the environment when it is not null, then restart the server.",
		"Do not retry; report the option in details.path to the app's engineers.",
	),
	WEBHOOK_ENDPOINT_SECRET_UNREADABLE: refusal(
		"Replace the secret with POST /webhook-endpoints/:id/rotate_secret; the stored secret was sealed under an earlier SENLY_SECRET.",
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
	REPORT_RANGE_TOO_LARGE: refusal(
		"Request at most 366 periods: move start closer to end, or switch interval from day to week or month.",
		"Do not repeat the request as sent; narrow the start and end range or use a longer interval, then send it again.",
	),
	SUBSCRIPTION_SCHEDULE_EXISTS: refusal(
		"Cancel the pending schedule with POST /subscription_schedules/:id/cancel, then schedule the new change.",
		"Find the pending schedule with GET /subscription_schedules?subscription_id=…&status=PENDING, cancel it with POST /subscription_schedules/:id/cancel, then send this request again.",
	),
	SUBSCRIPTION_SCHEDULE_NOT_PENDING: refusal(
		"Read the schedule with GET /subscription_schedules/:id; a COMPLETED, CANCELED or FAILED schedule has nothing left to cancel.",
		"Do not retry; the schedule already reached a final status. Create a new schedule if a change is still needed.",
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
	DISCOUNT_STACK_LIMIT_EXCEEDED: refusal(
		"Send at most `error.context.max_stacked` discounts, or raise discounts.maxStacked in createSenly.",
		"Do not resend this list; send at most context.max_stacked discounts.",
	),
	DISCOUNT_DUPLICATE: refusal(
		"List each discount once.",
		"Send the request again with each discount_id listed once.",
	),
	CUSTOMER_BALANCE_INSUFFICIENT: refusal(
		"Debit at most `error.context.balance`.",
		"Do not resend this amount; debit at most context.balance minor units, the customer's current balance.",
	),
	CUSTOMER_BALANCE_DRIFT: serverFault(
		"Run senly doctor to inspect the customer balance drift and reconcile customer_balances against customer_balance_transactions before retrying debits.",
	),
	CUSTOMER_HAS_BALANCE: refusal(
		"Refund or debit the customer's balance to 0 and let balance refunds succeed or cancel them, then delete the customer.",
		"Do not retry the delete yet; context.balances, context.in_flight_refunds and context.in_flight_payouts each list { amount, currency } per currency. Bring every balance to 0 with a refund or a negative POST /customers/:id/balance_transactions, and wait for the listed refunds and payouts to finish or cancel them, then delete the customer.",
	),
	CUSTOMER_HAS_OPEN_PAYMENTS: refusal(
		"Wait for the customer's live payment attempts and open receipts, refunds and payouts to reach a final status, then anonymize the customer.",
		"Do not retry until the customer has no live payment attempts or open payment receipts, refunds or payouts.",
	),
	INVOICE_PAYMENT_IN_PROGRESS: {
		action:
			"Apply the balance after the payment in `error.context.payment_intent_id` ends.",
		agent: {
			retry: "after_wait",
			wait_seconds: 60,
			needs_customer: false,
			instruction:
				"Wait 60 seconds, then send the same request again unless GET /invoices/:id shows status PAID.",
		},
	},
	PAYMENT_RECEIPT_ALREADY_APPLIED: refusal(
		"Leave the receipt as it is; it already paid the invoice in context.invoice_id or credited the customer in context.customer_id.",
		"Do not credit this receipt again; GET /payment_receipts/:id shows the invoice or customer it went to.",
	),
	PAYMENT_RECEIPT_ALREADY_CLAIMED: refusal(
		"Inspect the payment intent that already claimed this receipt; do not settle a second payment intent with the same provider receipt.",
		"Do not retry; this provider receipt already settled another payment intent.",
	),
	PAYMENT_RECEIPT_NOT_REVIEWABLE: settled(
		"Read the receipt with GET /payment_receipts/:id; only UNMATCHED or NEEDS_REVIEW receipts can be resolved.",
		"/payment_receipts/:id",
	),
	PAYMENT_RECEIPT_COMPETING_HINTS: refusal(
		"Inspect hinting_attempts on GET /payment_receipts/:id to confirm the rightful attempt, then retry with confirm_competing_hints: true.",
		"Do not retry without verifying ownership; inspect hinting_attempts on GET /payment_receipts/:id, then resend with confirm_competing_hints: true.",
	),
	PAYMENT_RECEIPT_SCREENING_BLOCKED: refusal(
		"Review the receipt's screening result before overriding; retry with override_screening: true only after compliance approval.",
		"Do not retry without approval; inspect screening on GET /payment_receipts/:id and resend with override_screening: true only if approved.",
	),
	PAYMENT_RECEIPT_PREDATES_ATTEMPT: refusal(
		"Verify that this earlier transfer genuinely belongs to the attempt, then retry with transfer_predates_attempt: true.",
		"Do not retry automatically; verify the timestamps on GET /payment_receipts/:id and resend with transfer_predates_attempt: true only if confirmed.",
	),
	PAYMENT_ATTEMPT_NOT_FOUND: notFound("payment intents", "/payment_intents"),
	PAYMENT_ATTEMPT_NOT_APPLICABLE: refusal(
		"Choose a compatible open or late payment attempt for the same network, asset and currency.",
		"Do not retry with this payment_attempt; inspect suggested_matches on GET /payment_receipts/:id.",
	),
	PAYMENT_RECEIPT_NOT_SETTLED: settled(
		"Only SETTLED balance-funded receipts can have their credit reassigned.",
		"/payment_receipts/:id",
	),
	PAYMENT_RECEIPT_NOT_BALANCE_FUNDED: refusal(
		"Only receipts that funded a customer balance can be reassigned with reassign_credit.",
		"Do not retry; this receipt did not fund an active customer balance.",
	),
	PAYMENT_RECEIPT_SAME_CUSTOMER: refusal(
		"Choose a different customer id than the customer who currently holds this receipt's credit.",
		"Do not resend the same customer id; pass the target customer's id instead.",
	),
	PAYMENT_RECEIPT_UNVERIFIED: {
		action:
			"Credit the receipt after the verification sweep confirms it with the payment provider.",
		agent: {
			retry: "after_wait",
			wait_seconds: 300,
			needs_customer: false,
			instruction:
				"Wait 300 seconds, then send the same request again once GET /payment_receipts/:id no longer shows status unverified.",
		},
	},
	PAYMENT_RECEIPT_CONFLICTING: refusal(
		"Check the transaction with the payment provider and record the payment by hand; Senly never credits a receipt with conflicting confirmations.",
		"Do not retry; a person must resolve this receipt with the payment provider.",
	),
	EXTERNAL_REVERSAL_TRANSFER_NOT_MISSING: refusal(
		"Leave the payment as it is; its transfer is on the chain, so there is nothing to reverse. Refund it with POST /refunds instead.",
		"Do not retry until the 24-hour recheck flags the payment's receipt with review_reason settled_transfer_missing.",
	),
	PAYMENT_INTENT_ALREADY_REVERSED: refusal(
		"Leave the payment as it is; refunds and reversals already cover all of it, and context.refund_id names an external reversal recorded on it.",
		"Do not retry; GET /refunds?payment_intent_id= shows the refunds and reversals that cover the payment, including context.refund_id.",
	),
	REFUND_PROVIDER_REFERENCE_IN_USE: refusal(
		"Check the reversal's provider receipt number against the refund in context.refund_id; send the request again only with the receipt number of this reversal and its exact amount.",
		"Do not retry; GET /refunds/:id with context.refund_id shows which payment and amount already hold this provider_reference.",
	),
	PROVIDER_CALLBACK_NOT_FOUND: refusal(
		"List provider callbacks with GET /provider_callbacks to find the id.",
		"Do not retry this id; list provider callbacks with GET /provider_callbacks and use an id from that list.",
	),
	INVALID_DUNNING_CONFIG: refusal(
		"Set the dunning field named in details.field to a value in details.allowed in createSenly, then restart the server.",
		"Do not retry; report the dunning field in details.field to the app's engineers.",
	),
	INVALID_REMINDER_LEAD_CONFIG: refusal(
		"Set the subscriptions option named in details.field to a value in details.allowed in createSenly, then restart the server.",
		"Do not retry; report the subscriptions option in details.field to the app's engineers.",
	),
	METHOD_NOT_ALLOWED: refusal(
		"Call this path with one of the methods listed in the Allow header.",
		"Do not retry with this method; send the request with a method listed in the Allow header.",
	),
	UNSUPPORTED_MEDIA_TYPE: refusal(
		"Send request bodies with the Content-Type application/json.",
		"Send the request again with the Content-Type header set to application/json.",
	),
	REQUEST_ORIGIN_FORBIDDEN: refusal(
		"Add the calling site's origin to trustedOrigins in createSenly, or call the API from the origin of baseURL.",
		"Do not retry from this origin; report the Origin header value to the app's engineers.",
	),
	INTERNAL_ERROR: serverFault(
		"Find the request_id in the server log and fix the error recorded there.",
	),
	INVALID_LINE_TAX: serverFault(
		"Fix the calculateLineTax plugin so it returns integers with the sign of the line amount, each at most the line amount.",
	),
	INVALID_API_VERSION: invalidValue(
		"api_version",
		"an API version Senly ships, such as the latest one listed in the error message",
	),
	INVALID_SCHEMA_VERSION: serverFault(
		"Set version in createSenly to a supported API version, then restart the server.",
	),
	INVALID_SCHEMA: serverFault(
		"Find the request_id in the server log and report the missing schema it names to the Senly maintainers.",
	),
	DRIZZLE_ADAPTER_DELETE_MANY_INVALID_RESULT: serverFault(
		"Check that the Drizzle and database driver versions match the ones Senly supports; deleteMany returned no row count.",
	),
	DRIZZLE_ADAPTER_UPDATE_MANY_INVALID_RESULT: serverFault(
		"Check that the Drizzle and database driver versions match the ones Senly supports; updateMany returned no row count.",
	),
	LEDGER_CURRENCY_INVALID: serverFault(
		"Compare the currency in the ledger with the currency registry and the original payment records before reporting balances.",
	),
	LEDGER_CURRENCY_UNSUPPORTED: refusal(
		"Use an API version that supports the currency in the ledger.",
		"Report the currency and API version to the application owner.",
	),
	LEDGER_GROUP_INVALID: serverFault(
		"Find the request_id in the server log and report the ledger posting it names to the Senly maintainers.",
	),
	LEDGER_GROUP_UNBALANCED: serverFault(
		"Find the request_id in the server log and report the ledger posting it names to the Senly maintainers.",
	),
	TEST_CLOCKS_NOT_ALLOWED_IN_PRODUCTION: serverFault(
		"Remove testClocks: true from createSenly, or run the app with NODE_ENV=development, then restart the server.",
	),
	STORAGE_NOT_CONFIGURED: serverFault(
		"Pass a StorageAdapter as storage in createSenly, then restart the server.",
	),
	IDEMPOTENCY_OWNERSHIP_LOST: waitThen(
		"Send the request again with the same Idempotency-Key to read the result of the request that took over the key.",
		5,
		"send the same request with the same Idempotency-Key.",
	),
	INVALID_FIELD_TYPE: refusal(
		"Send each field with the type the API Reference lists for it.",
		"Do not resend this body; correct the type of the field named in param, then send it again.",
	),
	NO_FIELDS_PROVIDED: refusal(
		"Send at least one field to change in the request body.",
		"Do not resend an empty body; include at least one field to change.",
	),
	INVALID_UUID: refusal(
		"Send ids exactly as the API returned them, prefix included.",
		"Do not resend this id; use an id exactly as the API returned it.",
	),
	INVALID_LIMIT: invalidValue("limit", "an integer from 1 to 100"),
	INVALID_STATUS: refusal(
		"Send a status value the API Reference lists for this object.",
		"Do not resend this status; use a status value listed for this object.",
	),
	INVALID_URL: invalidValue("url", "an absolute URL"),
	URL_NOT_HTTPS: invalidValue("url", "an https:// URL"),
	INVALID_AMOUNT: invalidValue(
		"amount",
		"a positive integer in minor units supported by the payment method",
	),
	INVALID_QUANTITY: invalidValue("quantity", "a positive integer"),
	INVALID_PROVIDER: invalidValue("provider", "an enabled payment provider ID"),
	DATABASE_CONSTRAINT_VIOLATION: refusal(
		"Correct the value of the field named in context.field.",
		"Do not resend this value; correct the field named in context.field, then send the request again.",
	),
	REQUIRED_FIELD_MISSING: refusal(
		"Send the field named in context.field.",
		"Send the request again with the field named in context.field.",
	),
	INVALID_PHONE_NUMBER: customerRefusal(
		"Collect a phone number in the payment provider's supported format.",
		"Do not retry this number; send a valid number for this payment method as phone_number.",
	),
	PHONE_NUMBER_REQUIRED: customerRefusal(
		"Collect the payer's phone number and send it as phone_number.",
		"Do not retry without a number; send the payer's phone number as phone_number.",
	),
	CALLBACK_RATE_LIMITED: callbackRateLimitGuidance(600),
	CALLBACK_SOURCE_IP_MISSING: serverFault(
		"Set trustedIpHeaders in createSenly to the header the proxy or tunnel writes the client IP to, then restart the server.",
	),
	CALLBACK_SOURCE_IP_FORBIDDEN: serverFault(
		"Check that provider callbacks come from the provider's callback IPs and that trustedIpHeaders names the header carrying the client IP.",
	),
	INVALID_PROVIDER_STATE_TRANSITION: serverFault(
		"Read the payment intent named in the message with GET /payment_intents/:id and reconcile the payment receipt against it.",
	),
	PAYMENT_PROVIDER_NOT_SUPPORTED: refusal(
		"Use a payment method supported by the provider.",
		"Do not retry; send a payment method supported by the provider.",
	),
	ACCOUNT_BALANCE_CONFLICT: refusal(
		"Request a newer balance and reconcile the conflicting reports with the provider.",
		"Wait for a newer balance report before using this account balance.",
	),
	PAYMENT_CAPABILITY_UNSUPPORTED: refusal(
		"Use a provider that supports the operation named in the message.",
		"Do not retry; this payment provider does not support the operation.",
	),
	...paymentRefusals,
	INVALID_PAYMENT_METHOD: customerRefusal(
		"Check the selected payment option and phone number.",
		"Wait for a valid payment selection before submitting the payment.",
	),
	PAYMENT_METHOD_INACTIVE: customerRefusal(
		"Set the payment provider variables that inspectProviders() reports as missing or invalid, then restart the server.",
		PAYMENT_METHOD_INACTIVE_INSTRUCTION,
	),
	PAYMENT_PAYER_INVALID: customerRefusal(
		"Show the customer message and collect the payer detail that the message names for this payment method.",
		"Do not retry unchanged; create a new payment intent with POST /payment_intents once the buyer gives a valid phone number or wallet address for this payment method.",
	),
	PAYMENT_METHOD_NOT_SUPPORTED_FOR_INVOICE: customerRefusal(
		"Choose a payment method whose currency equals the payment's currency.",
		"Do not retry unchanged; confirm the payment again with a payment method in the payment's currency.",
	),
	PAYMENT_NETWORK_UNAVAILABLE: customerRefusal(
		"Choose another payment method, or retry once the network is reachable again.",
		"Do not retry on this network; confirm the payment again with another payment method once the buyer picks one.",
	),
	PAYMENT_RESERVATION_CAPACITY_EXHAUSTED: waitThen(
		"Wait a minute for a reservation slot to free up, or choose another payment method or amount.",
		60,
		"send the same confirm request again, or choose another payment method.",
	),
	PAYMENT_PROMPT_FAILED: refusal(
		"Check GET /payment_intents/:id for the outcome before starting a new payment.",
		"Check GET /payment_intents/:id until it reaches a final state; start a new payment only after FAILED or CANCELED.",
	),
	PAYMENT_FAILED: refusal(
		"Check GET /payment_intents/:id for the outcome before starting a new payment.",
		"Check GET /payment_intents/:id until it reaches a final state; start a new payment only after FAILED or CANCELED.",
	),
	PAYMENT_INITIATION_FAILED: waitThen(
		"Check that Redis and the payment queues are running, then pay the subscription's OPEN invoice with POST /invoices/:id/pay; the subscription change is saved.",
		30,
		"pay the subscription's OPEN invoice from GET /invoices with POST /invoices/:id/pay; do not resend the subscription change.",
	),
	PAYMENT_IN_PROGRESS: waitThen(
		"Wait for the payment in progress to finish before voiding the invoice or expiring the checkout session.",
		60,
		"send the same request again unless GET /invoices/:id or GET /checkout/sessions/:id shows it paid.",
	),
	PAYMENT_INTENT_NOT_FOUND: notFound("payment intents", "/payment_intents"),
	PAYMENT_INTENT_NOT_UPDATABLE: settled(
		"Change a payment intent only before it is confirmed; read it with GET /payment_intents/:id.",
		"/payment_intents/:id",
	),
	PAYMENT_INTENT_STATUS_CHANGED: waitThen(
		"Read the payment intent with GET /payment_intents/:id and cancel again only if its status still allows it.",
		5,
		"send the same cancel request again unless GET /payment_intents/:id shows SUCCEEDED, FAILED or CANCELED.",
	),
	PAYMENT_INTENT_NOT_CONFIRMED: refusal(
		"Confirm the payment intent with POST /payment_intents/:id/confirm first.",
		"Confirm with POST /payment_intents/:id/confirm, then check GET /payment_intents/:id for the outcome.",
	),
	PAYMENT_INTENT_ALREADY_REQUIRES_ACTION: refusal(
		"Wait for the payment prompt to be answered; GET /payment_intents/:id shows the outcome.",
		"Check GET /payment_intents/:id until it reaches a final state; never charge again while REQUIRES_ACTION.",
	),
	PAYMENT_INTENT_REQUIRES_ACTION: refusal(
		"Wait for the payment prompt to be answered; GET /payment_intents/:id shows the outcome.",
		"Check GET /payment_intents/:id until it reaches a final state; never charge again while REQUIRES_ACTION.",
	),
	PAYMENT_INTENT_ALREADY_SUCCEEDED: refusal(
		"Show the payment as succeeded; refund it with POST /refunds if money must go back.",
		"Do not retry; the payment intent already succeeded.",
	),
	PAYMENT_INTENT_ALREADY_FAILED: refusal(
		"Create a new payment intent with POST /payment_intents to charge again.",
		"Do not retry this payment intent; create a new one with POST /payment_intents.",
	),
	PAYMENT_INTENT_ALREADY_CANCELED: refusal(
		"Create a new payment intent with POST /payment_intents to charge again.",
		"Do not retry this payment intent; create a new one with POST /payment_intents.",
	),
	PAYMENT_AMOUNT_EXCEEDS_INVOICE_BALANCE: refusal(
		"Charge at most the invoice's amount_due.",
		"Do not retry as is; set amount to at most the invoice's amount_due from GET /invoices/:id.",
	),
	PAYMENT_METHOD_NOT_FOUND: notFound("payment methods", "/payment_methods"),
	PAYMENT_METHOD_ALREADY_ATTACHED: refusal(
		"Detach the payment method with POST /payment_methods/:id/detach before attaching it to another customer.",
		"Do not retry; the payment method is already attached to a customer.",
	),
	PAYMENT_METHOD_ALREADY_DETACHED: refusal(
		"Skip the detach; the payment method is already detached.",
		"Do not retry; the payment method is already detached.",
	),
	PAYMENT_METHOD_ALREADY_EXISTS: refusal(
		"Use the customer's existing payment method for this phone number from GET /payment_methods.",
		"Do not retry; use the customer's existing payment method with this phone number.",
	),
	PAYMENT_METHOD_DEFAULT_CONFLICT: waitThen(
		"Send the request again once the other change to this customer's default payment method finishes.",
		5,
		"send the same request again.",
	),
	PAYMENT_METHOD_IN_USE: refusal(
		"Move the subscription to another payment method with PUT /subscriptions/:id, and detach this one with POST /payment_methods/:id/detach before deleting it.",
		"Do not retry; change the subscription's payment method or detach this one first.",
	),
	PAYMENT_METHOD_MISMATCH: refusal(
		"Use a payment method that belongs to the same customer.",
		"Do not retry as is; use a payment method of this customer from GET /payment_methods.",
	),
	NO_PAYMENT_METHOD: refusal(
		"Add a payment method for the customer with POST /payment_methods, or send payment_method_id with the pay request.",
		"Send the request again with payment_method_id.",
	),
	REFUND_NOT_FOUND: notFound("refunds", "/refunds"),
	REFUND_LINKED_TO_CREDIT_NOTE: refusal(
		"Retry the refund with POST /refunds/:id/process; it pays out an issued REFUND credit note.",
		"Do not cancel; process the refund again until it succeeds.",
	),
	CREDIT_NOTE_NOT_FOUND: notFound("credit notes", "/credit_notes"),
	CREDIT_NOTE_INVOICE_NOT_CREDITABLE: refusal(
		"Credit an OPEN or PAID invoice; read its status with GET /invoices/:id.",
		"Do not retry for this invoice while it is DRAFT, VOID or UNCOLLECTIBLE.",
	),
	CREDIT_NOTE_OUTCOME_NOT_ALLOWED: refusal(
		"Use REDUCE_AMOUNT_DUE on an OPEN invoice, or REFUND or CUSTOMER_BALANCE on a PAID invoice.",
		"Send the request again with the outcome the invoice status allows.",
	),
	CREDIT_NOTE_AMOUNT_EXCEEDS_INVOICE: refusal(
		"Lower the amount to the creditable amount in error.context, or credit fewer invoice items.",
		"Send the request again with a smaller amount.",
	),
	CREDIT_NOTE_LINE_NOT_FOUND: refusal(
		"Use invoice_item_id values from GET /invoices/:id lines.",
		"Send the request again with invoice items of this invoice.",
	),
	CREDIT_NOTE_REFUND_UNAVAILABLE: refusal(
		"Use outcome CUSTOMER_BALANCE, or lower the amount to the refundable amount in error.context.",
		"Do not retry the same REFUND credit note unchanged.",
	),
	CREDIT_NOTE_NOT_VOIDABLE: refusal(
		"Leave the credit note in place; issue a new invoice item to charge the amount again if needed.",
		"Do not retry the void.",
	),
	VAT_RELIEF_NOT_AVAILABLE: refusal(
		"Record VAT bad-debt relief only once on an UNCOLLECTIBLE accrual-basis invoice that still has unpaid VAT.",
		"Do not retry unless the invoice is accrual-basis, marked UNCOLLECTIBLE, and has unrelieved unpaid VAT.",
	),
	REFUND_ALREADY_IN_FLIGHT: refusal(
		"Let the payment intent's PENDING or PROCESSING refund finish, or cancel it with POST /refunds/:id/cancel, before creating another.",
		"Do not retry now; find the open refund with GET /refunds?payment_intent_id= and create another only after it is SUCCEEDED, FAILED or CANCELED.",
	),
	REFUND_ALREADY_PROCESSING: settled(
		"Read the refund with GET /refunds/:id; it is already processing or past it.",
		"/refunds/:id",
	),
	REFUND_AWAITING_APPROVAL: refusal(
		"Have another operator approve the refund's operator approval with POST /operator_approvals/:id/approve, then attach the transfer.",
		"Do not attach the transfer again until the refund's transfer_status is awaiting_transfer.",
	),
	REFUND_NOT_AWAITING_APPROVAL: settled(
		"Read the refund with GET /refunds/:id; it is no longer waiting for approval.",
		"/refunds/:id",
	),
	REFUND_TRANSFER_REQUIRED: refusal(
		"Send external_transfer with the network and transaction reference of the merchant's transfer to the refund destination.",
		"Do not resend without external_transfer.",
	),
	REFUND_DESTINATION_REFUSED: refusal(
		"Send the address exactly as the customer's wallet shows it, with its checksum; error.context.reason names the rule the refused address broke.",
		"Do not resend the same destination.",
	),
	REFUND_DESTINATION_OVERRIDE_REQUIRED: refusal(
		"Confirm the destination with the customer, then send the request again with destination_override: true; another operator approves it before the transfer is attached.",
		"Do not resend without destination_override.",
	),
	PAYMENT_RECEIPT_ALREADY_USED: refusal(
		"Attach the merchant's own transfer for this refund; this transfer already belongs to another refund.",
		"Do not resend this transfer reference unless the other refund failed.",
	),
	REFUND_IN_PROGRESS: refusal(
		"Wait for the invoice's open refunds to succeed or fail, then void the invoice again.",
		"Check GET /refunds/:id for each refund on the invoice's payments until none is PENDING or PROCESSING, then resend.",
	),
	REFUND_PAYMENT_RETURNED_TO_BALANCE: refusal(
		"Refund the customer balance instead; this payment went to the balance when its invoice was voided.",
		"Do not resend; the voided invoice's payments are in the customer balance, so refund from the balance.",
	),
	REFUND_PROVIDER_BALANCE_INSUFFICIENT: refusal(
		"Top up the provider account named in the error, then send the refund again.",
		"Do not retry until the provider business account is topped up; the refund was not created.",
	),
	PAYOUT_PROVIDER_BALANCE_INSUFFICIENT: refusal(
		"Top up the provider payout account named in the error, then send the payout again.",
		"Do not retry until the provider payout account is topped up; the payout was not sent.",
	),
	REFUND_ALREADY_SUCCEEDED: refusal(
		"Show the refund as succeeded; the money is already returned.",
		"Do not retry; the refund already succeeded.",
	),
	REFUND_ALREADY_FAILED: refusal(
		"Process the failed refund again with POST /refunds/:id/process.",
		"Do not retry this step; send POST /refunds/:id/process to process the failed refund again.",
	),
	REFUND_ALREADY_CANCELED: refusal(
		"Create a new refund with POST /refunds if money must still go back.",
		"Do not retry; the refund is canceled, so create a new one with POST /refunds if needed.",
	),
	REFUND_NOT_FAILED: settled(
		"Process a PENDING refund with POST /refunds/:id/process; only FAILED refunds are retried.",
		"/refunds/:id",
	),
	REFUND_NOT_PROCESSING: settled(
		"Read the refund with GET /refunds/:id; it has not started processing.",
		"/refunds/:id",
	),
	REFUND_AMOUNT_EXCEEDS_PAYMENT: refusal(
		"Refund at most the refundable balance named in the message.",
		"Do not retry as is; set amount to at most the refundable balance named in the message.",
	),
	PAYOUT_AMOUNT_OFF_STEP: refusal(
		"Send a payout amount that is a multiple of the provider's amount step.",
		"Do not retry as is; set amount to a multiple of the provider's amount step.",
	),
	REFUND_PAYMENT_INTENT_NOT_SUCCEEDED: refusal(
		"Refund only SUCCEEDED payment intents; cancel an unpaid one with POST /payment_intents/:id/cancel.",
		"Do not retry; the payment intent has not succeeded, so nothing can be refunded.",
	),
	CUSTOMER_NOT_FOUND: notFound("customers", "/customers"),
	CUSTOMER_ALREADY_EXISTS: refusal(
		"Use the existing customer from GET /customers, or send a different phone number or external ID.",
		"Do not retry; find the existing customer with GET /customers and use its id.",
	),
	PHONE_NUMBER_ALREADY_IN_USE: refusal(
		"Use a different phone number, or update the customer that already has it.",
		"Do not resend this phone number; another customer has it.",
	),
	EXTERNAL_ID_ALREADY_IN_USE: refusal(
		"Use a different external ID, or update the customer that already has it.",
		"Do not resend this external ID; another customer has it.",
	),
	CUSTOMER_HAS_ACTIVE_SUBSCRIPTIONS: refusal(
		"Cancel each of the customer's subscriptions that has not ended with POST /subscriptions/:id/cancel and cancel_at_period_end: false, then delete the customer.",
		"Do not retry; cancel each subscription of this customer whose status is not CANCELED or INCOMPLETE_EXPIRED, from GET /subscriptions, first.",
	),
	PRODUCT_NOT_FOUND: notFound("products", "/products"),
	PRODUCT_NAME_TAKEN: refusal(
		"Give the product a name no other product uses.",
		"Do not resend this name; choose a different product name.",
	),
	PRODUCT_HAS_ACTIVE_PRICES: refusal(
		"Set active: false on the product with PUT /products/:id, or on each of its prices with PUT /prices/:id, then delete the product.",
		"Do not retry; deactivate the product with PUT /products/:id first.",
	),
	PRODUCT_NOT_ACTIVE: refusal(
		"Set active: true on the product with PUT /products/:id, or use an active product.",
		"Do not retry; use an active product from GET /products.",
	),
	PRODUCT_TYPE_REQUIRED: refusal(
		"Set type on the product with PUT /products/:id before quoting its prices.",
		"Do not retry; report the product named in the message to the app's engineers.",
	),
	PRICE_NOT_FOUND: notFound("prices", "/prices"),
	PRICE_NOT_ACTIVE: refusal(
		"Use an active price, or set active: true on this one with PUT /prices/:id.",
		"Do not retry; use an active price from GET /prices.",
	),
	PRICE_ALREADY_ARCHIVED: refusal(
		"Create a new price with POST /prices; an archived price takes no changes.",
		"Do not retry; this price is archived, so use or create another price.",
	),
	PRICE_AMOUNT_IMMUTABLE: refusal(
		"Create a new price with POST /prices for the new amount, then archive this one.",
		"Do not retry; send the stored amount for this currency or create a new price.",
	),
	PRICE_NOT_QUOTABLE: refusal(
		"Quote only prices with a fixed unit_amount.",
		"Do not retry; quote prices with a fixed unit_amount instead.",
	),
	PRICE_NOT_RECURRING: refusal(
		"Use recurring or metered prices on subscriptions; sell one-time prices through a checkout session in PAYMENT mode.",
		"Do not retry; use a recurring or metered price for this subscription.",
	),
	PRICE_TYPE_MISMATCH: refusal(
		"Use recurring prices in SUBSCRIPTION mode and one-time prices in PAYMENT mode, and never mix the two in one quote.",
		"Do not retry as is; match the checkout mode to the price type, or split one-time and recurring items.",
	),
	PRICE_BILLING_INTERVAL_MISMATCH: refusal(
		"Use prices with the same billing interval on every item of a subscription.",
		"Do not retry as is; use prices whose billing interval matches the subscription's.",
	),
	PRICE_HAS_ACTIVE_SUBSCRIPTIONS: refusal(
		"Create a new price with the new tiers, or cancel the subscription named in context.subscription_id first.",
		"Do not retry; the subscription named in context.subscription_id still bills this price, so create a new price with the new tiers.",
	),
	CURRENCY_MISMATCH: refusal(
		"Use prices and discounts configured for the target currency, or add currency_options for it.",
		"Do not retry as is; match every price and discount to the target currency or configure currency_options for it.",
	),
	CURRENCY_SWITCH_LIMIT_EXCEEDED: refusal(
		"Pay in the checkout session's current currency, or create a new checkout session with POST /checkout/sessions.",
		"Do not retry switching currencies on this checkout session; pay in its current currency or open a new checkout session.",
	),
	INVALID_PRICING_MODEL: refusal(
		"Add tiers only to prices whose pricing_model is TIERED or VOLUME.",
		"Do not retry; this price's pricing model takes no tiers.",
	),
	INVALID_TIERS: invalidValue("tiers", "a list with at least one tier"),
	TIERS_REQUIRED: invalidValue("tiers", "a list with at least one tier"),
	TIERS_MAX_EXCEEDED: refusal(
		"Send fewer tiers for this price.",
		"Do not resend these tiers; send fewer tiers.",
	),
	INVALID_TIER_ORDER: refusal(
		"Order tiers by up_to ascending, with the up_to: null tier last.",
		"Do not resend these tiers; sort them by up_to ascending with the up_to: null tier last.",
	),
	INVALID_TIER_VALUE: refusal(
		"Send up_to as a positive integer and every amount as a non-negative integer on each tier.",
		"Do not resend these tiers; correct the tier at the index named in the message.",
	),
	INVALID_UP_TO: invalidValue(
		"up_to",
		"a positive integer, or null on the last tier",
	),
	INVALID_UNIT_AMOUNT: invalidValue(
		"unit_amount",
		"a non-negative integer in minor units",
	),
	INVALID_FLAT_AMOUNT: invalidValue(
		"flat_amount",
		"a non-negative integer in minor units",
	),
	MISSING_INFINITY_TIER: refusal(
		"End the tiers with one tier whose up_to is null.",
		"Do not resend these tiers; add a last tier with up_to: null.",
	),
	MULTIPLE_INFINITY_TIERS: refusal(
		"Set up_to: null on the last tier only.",
		"Do not resend these tiers; keep up_to: null on the last tier only.",
	),
	DUPLICATE_UP_TO: refusal(
		"Give every tier a different up_to.",
		"Do not resend these tiers; give every tier a different up_to.",
	),
	TIERS_ALREADY_EXIST: refusal(
		"Replace the tiers with PUT /prices/:price_id/tiers, or delete them with DELETE /prices/:price_id/tiers first.",
		"Do not retry; send the tiers with PUT /prices/:price_id/tiers instead.",
	),
	NO_TIERS_FOUND: refusal(
		"Skip the delete; this price has no tiers.",
		"Do not retry; GET /prices/:price_id/tiers shows this price has no tiers.",
	),
	DISCOUNT_NOT_FOUND: notFound("discounts", "/discounts"),
	DISCOUNT_CODE_TAKEN: refusal(
		"Give the discount a code no other discount uses.",
		"Do not resend this code; choose a different discount code.",
	),
	DISCOUNT_NOT_ACTIVE: refusal(
		"Set active: true on the discount with POST /discounts/:id, or send another discount_id.",
		"Do not resend this discount_id; send the request without discount_id or with an active discount.",
	),
	DISCOUNT_NOT_APPLICABLE_TO_CUSTOMER: refusal(
		"Use a discount open to this customer, or send the request without discount_id.",
		"Do not resend this discount_id for this customer; send the request without discount_id.",
	),
	DISCOUNT_FIRST_TIME_CUSTOMER_ONLY: refusal(
		"Use a discount without first_time_customer_only for returning customers, or send the request without discount_id.",
		"Do not resend this discount_id for this customer; send the request without discount_id.",
	),
	DISCOUNT_NOT_APPLICABLE_TO_ITEMS: refusal(
		"Use a discount that covers at least one of the subscription's products or prices, or send the request without discount_id.",
		"Do not resend this discount_id; send the request without discount_id or with a discount that covers these items.",
	),
	SUBSCRIPTION_NOT_FOUND: notFound("subscriptions", "/subscriptions"),
	SUBSCRIPTION_ITEM_NOT_FOUND: notFound(
		"the subscription's items",
		"/subscription_items?subscription_id=",
	),
	MISSING_SUBSCRIPTION_ID: refusal(
		"Send subscription_id when listing subscription items.",
		"Send the request again with the subscription_id query parameter.",
	),
	SUBSCRIPTION_NOT_ACTIVE: settled(
		"Change a subscription or report its usage only while it is ACTIVE, TRIALING or PAST_DUE.",
		"/subscriptions/:id",
	),
	SUBSCRIPTION_NOT_TRIALING: settled(
		"Send trial_end only while the subscription's status is TRIALING.",
		"/subscriptions/:id",
	),
	TRIAL_END_IN_PAST: refusal(
		'Send a trial_end Unix timestamp later than the current time, or "now" on update to end the trial.',
		'Send the request again with a later trial_end, or "now" on update.',
	),
	SUBSCRIPTION_ALREADY_CANCELED: refusal(
		"Create a new subscription with POST /subscriptions; a canceled subscription takes no changes.",
		"Do not retry; this subscription is canceled.",
	),
	SUBSCRIPTION_ALREADY_PAUSED: refusal(
		"Skip the pause; the subscription is already paused.",
		"Do not retry; the subscription is already paused.",
	),
	SUBSCRIPTION_NOT_PAUSED: settled(
		"Resume only paused subscriptions.",
		"/subscriptions/:id",
	),
	SUBSCRIPTION_CUSTOMER_MISMATCH: refusal(
		"Send the customer_id that owns the subscription.",
		"Do not retry as is; set customer_id to the subscription's customer from GET /subscriptions/:id.",
	),
	SUBSCRIPTION_ITEM_HAS_USAGE: refusal(
		"Keep the item; an item with recorded usage stays on the subscription until the subscription is canceled with POST /subscriptions/:id/cancel.",
		"Do not retry; this subscription item has recorded usage and cannot be deleted.",
	),
	LAST_ITEM: refusal(
		"Cancel the subscription with POST /subscriptions/:id/cancel instead of deleting its last item.",
		"Do not retry; cancel the subscription with POST /subscriptions/:id/cancel instead.",
	),
	RESUMES_AT_IN_PAST: invalidValue("resumes_at", "a time in the future"),
	PRORATION_CREDIT_NOT_SUPPORTED: refusal(
		"Cancel without prorate, then void the open invoice with POST /invoices/:id/void or refund the paid one with POST /refunds.",
		"Do not retry with prorate; cancel without it, then void or refund the period's invoice.",
	),
	PRORATION_REFUND_NOT_AVAILABLE: refusal(
		"Cancel with refund: false to credit the unused time to the customer balance, or refund a payment with POST /refunds.",
		"Do not retry with refund; cancel with refund: false or refund the payment with POST /refunds.",
	),
	SUBSCRIPTION_PERIOD_NOT_PAID: refusal(
		"Collect, void or mark uncollectible the current period's unpaid invoice, then switch the billing interval.",
		"Do not retry as is; settle the period's unpaid invoice first, then send the switch again.",
	),
	SUBSCRIPTION_USAGE_INVOICE_PENDING: refusal(
		"Wait until the usage of the period before the last billing interval switch is invoiced, then switch again.",
		"Do not retry now; send the switch again after the time in the message.",
	),
	SUBSCRIPTION_CANCELLATION_SCHEDULED: refusal(
		"Remove the scheduled cancellation with cancel_at_period_end: false, then switch the billing interval.",
		"Do not retry as is; send cancel_at_period_end: false first or in the same request.",
	),
	INVALID_STATUS_TRANSITION: refusal(
		"Read the object again and take the step its current status allows.",
		"Do not retry; read the object with its GET endpoint and take the step its current status allows.",
	),
	NOT_USAGE_BASED: refusal(
		"Create usage records only for items on TIERED or VOLUME prices with usage_aggregation set; send meter usage with POST /meter_events.",
		"Do not retry; this item's price takes no usage records.",
	),
	INVALID_RECORDED_AT: invalidValue(
		"recorded_at",
		"the time the usage happened",
	),
	RECORDED_AT_IN_FUTURE: invalidValue(
		"recorded_at",
		"the time the usage happened, at most 5 minutes after the server's current time",
	),
	RECORDED_AT_IN_INVOICED_PERIOD: refusal(
		"Record usage inside the subscription's open billing period; bill usage from an invoiced period as an invoice item with POST /invoice_line_items.",
		"Do not resend this usage; its period is already invoiced, so bill it as an invoice item with POST /invoice_line_items.",
	),
	TIMESTAMP_IN_INVOICED_PERIOD: refusal(
		"Send meter events inside the subscription's open billing period; bill usage from an invoiced period as an invoice item with POST /invoice_line_items.",
		"Do not resend this event; its period is already invoiced, so bill it as an invoice item with POST /invoice_line_items.",
	),
	SEAT_NOT_FOUND: notFound("the item's seats", "/subscription_items/:id/seats"),
	SEAT_ALREADY_ASSIGNED: refusal(
		"Skip the assignment; this seat is already on the item.",
		"Do not retry; GET /subscription_items/:id/seats already lists this seat.",
	),
	SEAT_CUSTOMER_ALREADY_ASSIGNED: refusal(
		"Revoke the customer's current seat on this item, or assign the seat to another customer.",
		"Do not retry; this customer already holds a seat on the item.",
	),
	SEAT_ALREADY_REVOKED: refusal(
		"Skip the revoke; this seat is already revoked.",
		"Do not retry; this seat is already revoked.",
	),
	SEAT_LIMIT_REACHED: refusal(
		"Raise the item's quantity with PUT /subscription_items/:id, or revoke a seat with DELETE /subscription_items/:id/seats/:seatId first.",
		"Do not retry; every seat on this item is assigned.",
	),
	SEAT_QUANTITY_BELOW_ASSIGNED: refusal(
		"Revoke seats with DELETE /subscription_items/:id/seats/:seatId until the assigned seats fit the new quantity.",
		"Do not retry; revoke seats first, or keep quantity at or above the assigned seats.",
	),
	SEAT_SUBSCRIPTION_NOT_ACTIVE: settled(
		"Assign seats only while the subscription is ACTIVE or TRIALING.",
		"/subscriptions/:id",
	),
	INVOICE_NOT_FOUND: notFound("invoices", "/invoices"),
	INVOICE_ITEM_NOT_FOUND: notFound("invoice items", "/invoice_line_items"),
	INVOICE_NOT_DRAFT: refusal(
		"Change only DRAFT invoices; void an OPEN invoice with POST /invoices/:id/void and create a new one for the corrected amount.",
		"Do not retry; the invoice is no longer a DRAFT, and context.status holds its status when present.",
	),
	INVOICE_NOT_OPEN: refusal(
		"Finalize a DRAFT invoice with POST /invoices/:id/finalize before taking payment; PAID and VOID invoices take no payment.",
		"Do not retry; only OPEN or UNCOLLECTIBLE invoices accept payments.",
	),
	INVOICE_NOT_FINALIZED: refusal(
		"Finalize the invoice with POST /invoices/:id/finalize first.",
		"Finalize the invoice with POST /invoices/:id/finalize, then send the request again.",
	),
	INVOICE_ALREADY_FINALIZED: refusal(
		"Skip the finalize; the invoice is already finalized.",
		"Do not retry; the invoice is already finalized.",
	),
	INVOICE_ALREADY_PAID: refusal(
		"Show the invoice as paid; refund its payment with POST /refunds if money must go back.",
		"Do not retry; the invoice is already paid.",
	),
	INVOICE_ALREADY_VOIDED: refusal(
		NEW_INVOICE_ACTION,
		"Do not retry; the invoice is void, so create a new invoice with POST /invoices for any amount still owed.",
	),
	INVOICE_ALREADY_UNCOLLECTIBLE: refusal(
		"Collect payment on the invoice with POST /invoices/:id/pay; an uncollectible invoice cannot be voided or finalized.",
		"Do not retry; the invoice is marked uncollectible.",
	),
	INVOICE_NO_LINE_ITEMS: refusal(
		"Add an invoice item with POST /invoice_line_items, then finalize the invoice.",
		"Do not retry; add at least one invoice item with POST /invoice_line_items first.",
	),
	INVOICE_TOTAL_NEGATIVE: refusal(
		"Lower the credit or discount so the invoice total stays at zero or more.",
		"Do not retry as is; the change would bring the invoice total below zero.",
	),
	INVOICE_CUSTOMER_MISMATCH: refusal(
		"Set customer_id to the invoice's customer named in the message.",
		"Do not retry as is; set customer_id to the invoice's customer named in the message.",
	),
	CHECKOUT_SESSION_NOT_FOUND: notFound(
		"checkout sessions",
		"/checkout/sessions",
	),
	LINE_ITEMS_REQUIRED: invalidValue(
		"line_items",
		"a list with at least one item",
	),
	SESSION_NOT_OPEN: refusal(
		"Skip the expire; the checkout session is no longer OPEN.",
		"Do not retry; the checkout session is already complete or expired.",
	),
	CHECKOUT_SESSION_ALREADY_COMPLETE: refusal(
		"Show the checkout session as paid; no further payment is needed.",
		"Do not pay or expire this checkout session; it is already complete.",
	),
	CHECKOUT_SESSION_EXPIRED: refusal(
		NEW_CHECKOUT_SESSION_ACTION,
		"Create a new checkout session; this one expired.",
	),
	CHECKOUT_SESSION_ALREADY_EXPIRED: refusal(
		"Skip the expire; the checkout session is already expired.",
		"Do not retry; the checkout session is already expired.",
	),
	PAYMENT_LINK_NOT_FOUND: customerRefusal(
		"Check that the id or token names an existing payment link: one from GET /payment_links, or the link sent with an invoice.",
		"Do not retry this id or token; list payment links with GET /payment_links, or use the payment link sent with the invoice.",
	),
	PAYMENT_LINK_INACTIVE: refusal(
		"Turn the link back on with POST /payment_links/:id and active true, or share an active link.",
		"Do not retry this link; it is inactive and opens no new checkout sessions.",
	),
	PAYMENT_LINK_ENDED: refusal(
		"Create a new payment link; this one is past its end date.",
		"Do not retry this link; it is past its end date and opens no new checkout sessions.",
	),
	PAYMENT_LINK_SOLD_OUT: refusal(
		"Create a new payment link; every place on this one is taken.",
		"Do not retry this link; it reached its purchase limit and opens no new checkout sessions.",
	),
	PAYMENT_LINK_PRICE_MIX: refusal(
		"Put one-time prices and recurring or metered prices in separate payment links.",
		"Send the request again with only one-time prices, or only recurring and metered prices.",
	),
	PAYMENT_LINK_TRIAL_NOT_ALLOWED: refusal(
		"Send trial_period_days only on payment links with recurring or metered prices.",
		"Send the request again without trial_period_days.",
	),
	PROMOTION_CODES_NOT_ALLOWED: refusal(
		"Create the checkout session with allow_promotion_codes true to accept codes.",
		"Do not retry the code on this session; it accepts no promotion codes.",
	),
	DISCOUNT_NOT_APPLICABLE: refusal(
		"Read context.reason for the discount rule the session fails, then use another code or change the session.",
		"Do not retry the same code on this session unless the session or discount changes.",
	),
	CHECKOUT_SESSION_TRIAL_NOT_ALLOWED: refusal(
		"Send trial_period_days only on SUBSCRIPTION checkout sessions.",
		"Send the request again without trial_period_days.",
	),
	CHECKOUT_SESSION_CUSTOMER_REQUIRED: refusal(
		"Send customer_id with payment_method_id; a guest checkout takes no saved payment method.",
		"Send the request again with customer_id, or without payment_method_id.",
	),
	RECEIPT_NOT_AVAILABLE: waitThen(
		"Request the receipt after the invoice is paid; GET /pay/:token/attempt returns stage succeeded once it is.",
		10,
		"poll GET /pay/:token/attempt until stage is succeeded and request the receipt again.",
	),
	CHECKOUT_SUBSCRIPTION_NOT_STARTABLE: refusal(
		"The message names the price, meter or limit that stops the subscription; change the session's prices or the customer's subscriptions.",
		"Do not retry this session unchanged; create a new checkout session.",
	),
	CHECKOUT_SESSION_CHANGED: refusal(
		"Read the checkout session again; a payment started, a subscription started or its promotion code changed after it was read.",
		"Retry only after reading the session again.",
	),
	WEBHOOK_ENDPOINT_NOT_FOUND: notFound(
		"webhook endpoints",
		"/webhook-endpoints",
	),
	WEBHOOK_DELIVERY_NOT_FOUND: notFound(
		"webhook deliveries",
		"/webhook-deliveries",
	),
	DUPLICATE_WEBHOOK_URL: refusal(
		"Change the existing endpoint for this URL with PUT /webhook-endpoints/:id instead of adding another.",
		"Do not retry; GET /webhook-endpoints already lists an endpoint with this URL.",
	),
	INVALID_EVENT_TYPE: refusal(
		"Use an event type the API Reference lists or a plugin registers.",
		"Do not resend this value; use an event type the API Reference lists.",
	),
	EVENTS_REQUIRED: invalidValue(
		"enabled_events",
		"a list with at least one event type",
	),
	EVENT_NOT_FOUND: notFound("events", "/events"),
	USAGE_RECORD_NOT_FOUND: notFound("usage records", "/usage_records"),
	METER_NOT_FOUND: notFound("meters", "/meters"),
	METER_EVENT_NOT_FOUND: notFound("meter events", "/meter_events"),
	NO_ACTIVE_METER: refusal(
		"Create a meter for this event_name with POST /meters, or set active: true on its meter with PUT /meters/:id.",
		"Do not retry; check event_name against the active meters in GET /meters.",
	),
	INVALID_METER_PROPERTY: refusal(
		"Send the event property named in the message with the type and range the message states.",
		"Do not resend this event; correct the property named in the message, then send it again.",
	),
	METER_IN_USE: refusal(
		"Create a new meter with POST /meters for a changed definition; to deactivate this one, cancel the subscription named in context.subscription_id first.",
		"Do not retry; create a new meter instead of changing one a price or live subscription uses.",
	),
	BENEFIT_NOT_FOUND: notFound("benefits", "/benefits"),
	BENEFIT_NOT_ATTACHED: notFound(
		"the product's benefits",
		"/products/:id/benefits",
	),
	BENEFIT_FILE_NOT_FOUND: notFound(
		"the benefit's files",
		"/benefits/:id/files",
	),
	BENEFIT_ALREADY_ATTACHED: refusal(
		"Skip the attach; the benefit is already on this product.",
		"Do not retry; GET /products/:id/benefits already lists this benefit.",
	),
	BENEFIT_FILE_FORBIDDEN: refusal(
		"Link customers only to files in the benefits they hold.",
		"Do not retry; this customer holds no benefit that includes this file.",
	),
	BENEFIT_FILE_TOO_LARGE: refusal(
		"Upload files of at most 25 MB.",
		"Do not resend this file; upload a file of at most 25 MB.",
	),
	BENEFIT_HAS_ACTIVE_GRANTS: refusal(
		"Keep the benefit until no customer holds an active grant of it; detach it from products with DELETE /products/:id/benefits/:benefitId to stop new grants.",
		"Do not retry; customers still hold active grants of this benefit.",
	),
	BENEFIT_INVALID_PROPERTIES: refusal(
		"Correct the benefit properties named in the message; a GitHub benefit needs an organization repository the GitHub credential administers.",
		"Do not resend these properties; correct the ones named in the message.",
	),
	BENEFIT_NOT_FILE_DOWNLOADS: refusal(
		"Attach files only to FILE_DOWNLOADS benefits.",
		"Do not retry; this benefit is not a FILE_DOWNLOADS benefit.",
	),
	BENEFIT_PORTAL_NOT_FOUND: customerRefusal(
		"Send the customer the benefits link from their latest benefits email.",
		"Do not retry this token; use the benefits link from the customer's latest benefits email.",
	),
	BENEFIT_PORTAL_SESSION_EXPIRED: customerRefusal(
		"Send the customer a new benefits link: create one with POST /benefits/portal/sessions.",
		"Do not retry this token; it expired or was revoked. Create a new link with POST /benefits/portal/sessions.",
	),
	BENEFIT_PORTAL_SESSION_NOT_FOUND: refusal(
		"Use the session id at the start of the benefits link token, or create a link with POST /benefits/portal/sessions.",
		"Do not retry this id; read it from the start of the link's token or create a new session with POST /benefits/portal/sessions.",
	),
	CUSTOMER_PORTAL_SESSION_NOT_FOUND: refusal(
		"Create a customer portal session with POST /customer_portal/sessions and open its url.",
		"Do not retry this token; create a new session with POST /customer_portal/sessions.",
	),
	CUSTOMER_PORTAL_SESSION_EXPIRED: refusal(
		"Create a new customer portal session with POST /customer_portal/sessions and open its url.",
		"Do not retry this token; it expired. Create a new session with POST /customer_portal/sessions.",
	),
	SUBSCRIPTION_NOT_CANCELING: refusal(
		"Read the subscription first; only a subscription set to cancel can be resumed.",
		"Do not retry; the subscription already renews at period end.",
	),
	BENEFIT_SLUG_CONFLICT: refusal(
		"Give the benefit a slug no other benefit uses.",
		"Do not resend this slug; choose a different benefit slug.",
	),
	BENEFIT_SLUG_IMMUTABLE: refusal(
		"Leave slug out of the update; create a new benefit with POST /benefits for a different slug.",
		"Send the update again without slug.",
	),
	BENEFIT_TYPE_IMMUTABLE: refusal(
		"Leave type out of the update; create a new benefit with POST /benefits for a different type.",
		"Send the update again without type.",
	),
	BENEFIT_GRANT_NOT_FOUND: notFound("benefit grants", "/benefit_grants"),
	BENEFIT_GRANT_INVALID_PROPERTIES: refusal(
		"Set meter_slug and units in the credits benefit's properties with PUT /benefits/:id.",
		"Do not retry; report the benefit named in the message to the app's engineers.",
	),
	BENEFIT_GRANT_METER_NOT_FOUND: refusal(
		"Create a meter with the slug named in the message with POST /meters, or point the benefit's meter_slug at an existing meter with PUT /benefits/:id.",
		"Do not retry; report the benefit named in the message to the app's engineers.",
	),
	BENEFIT_GRANT_ALREADY_GRANTED: settled(
		"Skip this step; the customer already holds the benefit.",
		"/customers/:id/state",
	),
	BENEFIT_GRANT_ALREADY_FAILED: settled(
		"Retry the failed grant instead of repeating this step.",
		"/customers/:id/state",
	),
	BENEFIT_GRANT_ALREADY_REVOKED: settled(
		"Grant the benefit again instead of repeating this step; the grant is revoked.",
		"/customers/:id/state",
	),
	BENEFIT_GRANT_NOT_FAILED: settled(
		"Retry only failed grants.",
		"/customers/:id/state",
	),
	BENEFIT_GRANT_NOT_GRANTED: settled(
		"Revoke only granted grants; a pending or failed grant holds no access.",
		"/benefit_grants/:id",
	),
	BENEFIT_GRANT_EXPIRY_IN_PAST: refusal(
		"Send expires_at as a Unix time in seconds later than now, or leave it out for a grant with no end date.",
		"Send the request again with a later expires_at.",
	),
	BENEFIT_GRANT_NOT_REVOKED: settled(
		"Grant again only revoked grants.",
		"/customers/:id/state",
	),
	BENEFIT_FULFILLMENT_ALREADY_DELIVERED: settled(
		"Skip this step; the benefit is already delivered.",
		"/customers/:id/state",
	),
	BENEFIT_FULFILLMENT_NOT_FAILED: settled(
		"Retry only failed deliveries; redeliver a delivered benefit instead.",
		"/customers/:id/state",
	),
	BENEFIT_FULFILLMENT_NOT_DELIVERED: settled(
		"Redeliver only delivered benefits; retry a failed delivery instead.",
		"/customers/:id/state",
	),
	CONTENT_LENGTH_REQUIRED: refusal(
		"Send uploads with a Content-Length header.",
		"Send the upload again with a Content-Length header.",
	),
	INVALID_MULTIPART_BODY: refusal(
		"Send uploads as multipart/form-data with the file in a field named file.",
		"Send the upload again as multipart/form-data with the file in a field named file.",
	),
	FILE_FIELD_REQUIRED: refusal(
		"Send uploads as multipart/form-data with the file in a field named file.",
		"Send the upload again with the file in a field named file.",
	),
	UPLOAD_REQUEST_UNREADABLE: refusal(
		"Upload benefit files over HTTP with POST /benefits/:id/files.",
		"Do not retry; upload the file over HTTP with POST /benefits/:id/files.",
	),
	DISCORD_BENEFIT_MISSING_GUILD_ID: refusal(
		"Set guild_id in the Discord benefit's properties with PUT /benefits/:id.",
		"Do not retry; report the benefit named in the message to the app's engineers.",
	),
	GITHUB_BENEFIT_MISSING_REPO: refusal(
		"Set owner and repository in the GitHub benefit's properties with PUT /benefits/:id.",
		"Do not retry; report the benefit named in the message to the app's engineers.",
	),
	DISCORD_LINK_MISSING_TOKEN: customerRefusal(
		"Reconnect Discord from the benefits link.",
		"Do not retry; the customer's Discord connection is missing its token and must be reconnected from the benefits link.",
	),
	GITHUB_LINK_MISSING_USERNAME: customerRefusal(
		"Reconnect GitHub from the benefits link.",
		"Do not retry; the customer's GitHub connection is missing its username and must be reconnected from the benefits link.",
	),
	GITHUB_REPOSITORIES_UNAVAILABLE: waitThen(
		"Check the GitHub plugin credential and GitHub's status; the message carries GitHub's error.",
		30,
		"send the same request again.",
	),
	LICENSE_KEY_NOT_FOUND: notFound("license keys", "/license_keys"),
	LICENSE_KEY_ACTIVATION_NOT_FOUND: notFound(
		"the key's activations",
		"/license_keys/:id/activations",
	),
	LICENSE_KEY_ACTIVATION_LIMIT: refusal(
		"Remove an activation with DELETE /license_keys/:id/activations/:activationId, or raise limit_activations with PATCH /license_keys/:id.",
		"Do not retry; the key has no free activation until one is removed.",
	),
	LICENSE_KEY_INVALID_STATUS_TRANSITION: settled(
		"Read the key with GET /license_keys/:id; its status does not allow the change named in the message.",
		"/license_keys/:id",
	),
	LICENSE_KEY_REVOKED_IMMUTABLE: refusal(
		"Use another license key; a revoked key takes no changes.",
		"Do not retry; this license key is revoked.",
	),
	AGENT_IDENTITY_NOT_FOUND: notFound("agent identities", "/agents/identities"),
	AGENT_IDENTITY_NOT_ACTIVE: refusal(
		"Use an ACTIVE agent identity; a REVOKED identity takes no new quotes or orders.",
		"Do not retry with this agent identity; it is not ACTIVE.",
	),
	AGENT_IDENTITY_ALREADY_EXISTS: refusal(
		"Use the existing agent identity from GET /agents/identities, or send a different external_id.",
		"Do not retry; find the agent identity with this external_id in GET /agents/identities and use its id.",
	),
	AGENT_AUTHORIZATION_POLICY_NOT_FOUND: notFound(
		"agent authorization policies",
		"/agents/policies",
	),
	AGENT_AUTHORIZATION_POLICY_REQUIRED: refusal(
		"Send authorization_policy_id with the quote; create a policy with POST /agents/policies if the agent has none.",
		"Send the request again with authorization_policy_id of a policy from GET /agents/policies.",
	),
	AGENT_AUTHORIZATION_POLICY_INACTIVE: refusal(
		"Set active: true on the policy with PATCH /agents/policies/:id, or quote with another active policy.",
		"Do not retry; send authorization_policy_id of an active policy from GET /agents/policies.",
	),
	AGENT_AUTHORIZATION_POLICY_MISMATCH: refusal(
		"Use an authorization policy that belongs to the agent identity in the request.",
		"Do not retry as is; create a new quote with POST /agents/quotes and an authorization_policy_id of this agent identity.",
	),
	AGENT_AUTHORIZATION_POLICY_UNAVAILABLE: refusal(
		"Create a new quote with POST /agents/quotes under a policy of the quote's agent identity.",
		"Do not retry this quote; create a new quote with POST /agents/quotes and an authorization_policy_id of this agent identity from GET /agents/policies.",
	),
	AGENT_POLICY_MAX_AMOUNT_EXCEEDED: refusal(
		"Raise max_amount in the policy's limit for the order's currency with PATCH /agents/policies/:id, or quote a smaller total.",
		"Do not retry this quote; quote a total at or below max_amount in the policy's limit for the order's currency.",
	),
	AGENT_CURRENCY_NOT_AUTHORIZED: refusal(
		"Add a limit for the order's currency to the agent authorization policy, or quote in an authorized currency.",
		"Do not retry; this policy has no limit for context.currency.",
	),
	AGENT_POLICY_PROVIDER_NOT_ALLOWED: refusal(
		"Add the provider to allowed_providers with PATCH /agents/policies/:id.",
		"Do not retry; this policy does not allow the provider named in the message.",
	),
	COLLECTION_METHOD_NOT_AVAILABLE: refusal(
		"Use collection_method SEND_INVOICE for this currency.",
		"Do not retry with an unsupported collection method; use SEND_INVOICE for context.currency.",
	),
	AGENT_COMMERCE_TRIAL_NOT_SUPPORTED: refusal(
		"Quote recurring prices without a trial period; a trial starts a subscription with POST /subscriptions.",
		"Do not retry; quote recurring prices that have no trial period.",
	),
	AGENT_QUOTE_NOT_FOUND: notFound("agent quotes", "/agents/quotes"),
	AGENT_QUOTE_EXPIRED: refusal(
		"Create a new quote with POST /agents/quotes.",
		"Do not retry; create a new quote with POST /agents/quotes.",
	),
	AGENT_QUOTE_NOT_OPEN: refusal(
		"Create a new quote with POST /agents/quotes; this quote is no longer open.",
		"Do not retry; create a new quote with POST /agents/quotes.",
	),
	AGENT_ORDER_NOT_FOUND: notFound("agent orders", "/agents/orders"),
	AGENT_ORDER_APPROVAL_EXPIRED: refusal(
		"Create a new quote and order; the approval window of this order closed and the order is expired.",
		"Do not retry; create a new quote with POST /agents/quotes and a new order with POST /agents/orders.",
	),
	AGENT_ORDER_APPROVAL_NOT_REQUIRED: settled(
		"Approve only orders in REQUIRES_APPROVAL.",
		"/agents/orders/:id",
	),
	AGENT_ORDER_INVALID_STATE_TRANSITION: settled(
		"Read the order with GET /agents/orders/:id and take the step its status allows.",
		"/agents/orders/:id",
	),
	AGENT_ORDER_REJECTION_NOT_ALLOWED: settled(
		"Reject only orders in REQUIRES_APPROVAL or APPROVED.",
		"/agents/orders/:id",
	),
	AGENT_ORDER_CANCELLATION_NOT_ALLOWED: settled(
		"Cancel only orders in APPROVED or CHECKOUT_CREATED.",
		"/agents/orders/:id",
	),
	AGENT_ORDER_NOT_APPROVED: refusal(
		"Approve the order with POST /agents/orders/:id/approve before creating its checkout session.",
		"Do not retry until GET /agents/orders/:id shows status APPROVED.",
	),
	AGENT_ORDER_TOTAL_CHANGED: refusal(
		"Create a new quote and order; the live prices of the order's items no longer add up to the approved total.",
		"Do not retry; create a new quote with POST /agents/quotes and a new order with POST /agents/orders.",
	),
	AGENT_ORDER_PAYMENT_METHOD_REQUIRED: refusal(
		"Send payment_method_id with POST /agents/orders/:id/checkout_session.",
		"Send the request again with payment_method_id.",
	),
	AGENT_ORDER_PROVIDER_MISMATCH: refusal(
		"Use a payment method whose provider matches the order's provider.",
		"Do not retry as is; send a payment_method_id whose provider matches the order's.",
	),
	AGENT_ORDER_PAYMENT_IN_PROGRESS: waitThen(
		"Wait for the order's payment intent to reach a final state before creating another checkout session.",
		30,
		"send the same request again.",
	),
	AGENT_ORDER_PAYMENT_ALREADY_SUCCEEDED: refusal(
		"Show the order as paid; its payment intent already succeeded.",
		"Do not pay again; this agent order is already paid.",
	),
	AGENT_ORDER_PAYMENT_REQUIRES_CANCELLATION: refusal(
		"Cancel the payment intent named in the message with POST /payment_intents/:id/cancel, then create the checkout session again.",
		"Cancel the payment intent named in the message with POST /payment_intents/:id/cancel, then send the request again.",
	),
	AGENT_ORDER_PAYMENT_CANCELLATION_UNVERIFIED: refusal(
		"Check the provider statement for the canceled payment intent named in the message before charging this order again; its prompt may have reached the phone.",
		"Do not retry; report the agent order to the app's engineers to confirm whether the canceled payment collected money.",
	),
	TEST_CLOCK_NOT_FOUND: notFound("test clocks", "/test_clocks"),
	TEST_CLOCK_TIME_BACKWARDS: refusal(
		"Advance to a time after the clock's frozen_time.",
		"Do not resend this time; set to to a time after context.frozen_time.",
	),
	TEST_CLOCK_ADVANCING: waitThen(
		"Wait for the test_clock.ready event, or for GET /test_clocks/:id to show status READY, before advancing again.",
		5,
		"advance again once GET /test_clocks/:id shows status READY.",
	),
	TEST_CLOCK_ADVANCE_TOO_FAR: refusal(
		"Advance to context.latest_allowed_to first, then advance again.",
		"Advance to context.latest_allowed_to, then send another advance to the later time.",
	),
	TEST_CLOCK_NO_NEXT_EVENT: refusal(
		"Create a subscription on the clock, or advance with to set to a time.",
		"Do not retry as sent; the clock has no renewal, trial end or dunning retry to run before context.searched_to.",
	),
	TEST_CLOCK_CUSTOMER_LIMIT: refusal(
		"Create another test clock with POST /test_clocks for more customers.",
		"Do not retry; create another test clock with POST /test_clocks.",
	),
	TEST_CLOCK_CUSTOMER_IMMUTABLE: refusal(
		"Create a new customer with POST /customers on the other test clock.",
		"Do not retry; create a new customer on the other test clock instead.",
	),
	INVALID_TEST_CLOCK_OUTCOME: invalidValue(
		"outcome",
		"one of the values in context.allowed",
	),
	TEST_CLOCK_ACCOUNT_NOT_ON_CLOCK: refusal(
		"Use the payment account of a customer on this clock, or an unknown account to test unmatched payments.",
		"Do not resend this account; use an account of a customer on this clock.",
	),
	TEST_CLOCK_ADVANCE_FAILED: refusal(
		"Fix the failure in context.cause for the event in context.event, then advance again to resume.",
		"Do not retry as is; report context.cause to the app's engineers, then advance again after the fix.",
	),
	TEST_CLOCK_WAIT_TIMEOUT: waitThen(
		"Start a worker that processes the test-clock-advance queue, then read GET /test_clocks/:id until status is READY or FAILED.",
		30,
		"read GET /test_clocks/:id until status is READY or FAILED.",
	),
	ENTITLEMENT_OVERRIDE_SUBSCRIPTION_NOT_LIVE: refusal(
		"Set limit overrides only on ACTIVE, TRIALING or PAST_DUE subscriptions.",
		"Do not retry on this subscription; set the override on a live subscription of the same customer.",
	),
	ENTITLEMENT_OVERRIDE_NOT_FOUND: refusal(
		"Use a key from GET /subscriptions/:id/entitlement_overrides.",
		"Do not retry; GET /subscriptions/:id/entitlement_overrides lists the keys that have an override.",
	),
	LIMIT_USAGE_OUT_OF_RANGE: refusal(
		"Send an add that keeps the count between 0 and 2147483647, or set the count to a value in that range.",
		"Do not repeat the request as sent; read context.used for the current count, then send an add or a set that lands between 0 and 2147483647.",
	),
	LIMIT_REACHED: refusal(
		"Block the action the count tracks while GET /customers/:id/state shows remaining at 0 or below; lower the count with a negative add, or grant a higher limit with a benefit or a limit override.",
		"Do not resend this add; it stays refused until the count drops or the limit rises. Read context.used and context.limit for the current count and limit.",
	),
	BILLING_THRESHOLDS_NOT_SUPPORTED: refusal(
		"Leave out billing_thresholds for VOLUME prices and for prices on a meter with MIN, AVG, LAST_DURING_PERIOD or LAST_EVER aggregation.",
		"Do not repeat the request as sent; remove billing_thresholds, or use a PER_UNIT, PACKAGE, FLAT or TIERED price on a COUNT, SUM, MAX or UNIQUE_COUNT meter, then send it again.",
	),
};

for (const guidance of Object.values(API_ERROR_GUIDANCE)) {
	Object.freeze(guidance.agent);
	Object.freeze(guidance);
}
Object.freeze(API_ERROR_GUIDANCE);
