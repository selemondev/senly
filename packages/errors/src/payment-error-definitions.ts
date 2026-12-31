import type { ProviderErrorOperation } from "@senly/shared";

import type { ServedPaymentErrorCode } from "./served-payment-error-codes";
import {
	GENERIC_CUSTOMER_PAYMENT_MESSAGE,
	GENERIC_CUSTOMER_PAYOUT_MESSAGE,
	GENERIC_CUSTOMER_REFUND_MESSAGE,
	NEW_ATTEMPT_INSTRUCTION,
} from "./shared";
import { ERROR_TYPE } from "./types";
import type { AgentGuidance, ErrorGuidance, ErrorType } from "./types";

/** One Senly payment error: its code, HTTP status, wording and guidance for engineers, agents and buyers. */
export type PaymentErrorDefinition<C extends string = string> = {
	code: C;
	type: ErrorType;
	statusCode: number;
	message: string;
	action: string;
	agent: AgentGuidance;
	customerMessage: string;
	url: string;
};

/** Provider wording that replaces a core definition's text for that provider. */
export type PaymentErrorWording = {
	message?: string;
	action?: string;
	customerMessage?: string;
	agentInstruction?: string;
};

/** The provider operation a result code came from. */
export type ProviderErrorContext = ProviderErrorOperation;

/** What a payment provider adds to the core payment errors: its result code maps, its fallback code, its own codes and its wording. */
export type ProviderErrors<C extends string = string> = {
	readonly providerId?: string;
	readonly codes: Readonly<
		Record<ProviderErrorContext, ReadonlyMap<string, PaymentErrorCode | C>>
	>;
	readonly fallback: PaymentErrorCode | C;
	apiGuidance?: Readonly<Record<string, ErrorGuidance>>;
	wording?: Partial<Record<PaymentErrorCode, PaymentErrorWording>>;
} & (string extends C
	? { readonly definitions?: Readonly<Record<string, PaymentErrorDefinition>> }
	: [Exclude<C, PaymentErrorCode>] extends [never]
		? { readonly definitions?: never }
		: {
				readonly definitions: {
					readonly [
						K in Exclude<C, PaymentErrorCode>
					]: PaymentErrorDefinition<K>;
				};
			});

/** The payment network whose wording a payment error takes: its display name and its provider's errors. */
export type PaymentErrorSource = {
	networkName: string;
	errors: ProviderErrors;
};

const FIX_PROVIDER_CREDENTIALS_INSTRUCTION =
	"Do not retry; correct the provider credentials for this environment, then confirm the payment intent again with POST /payment_intents/:id/confirm.";

/** Senly's payment errors keyed by code, with `{network}` standing for the payment network's name. */
export const PAYMENT_ERROR_DEFINITIONS = {
	test_clocks_disabled: {
		code: "test_clocks_disabled",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 404,
		message:
			"Test clocks are turned off, and this payment belongs to a test clock customer.",
		action:
			"Set testClocks: true in createSenly and run the app with NODE_ENV=development, then try again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry; set testClocks: true in createSenly and NODE_ENV=development, then start the payment again.",
		},
		customerMessage: "The payment could not be started. Try again.",
		url: "https://senly.dev/docs/errors/test-clocks-disabled",
	},
	insufficient_funds: {
		code: "insufficient_funds",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message: "The customer's {network} balance was too low for this payment.",
		action:
			"Show the customer message and offer a new attempt once the buyer has topped up {network}.",
		agent: {
			retry: "new_attempt",
			needs_customer: true,
			instruction: NEW_ATTEMPT_INSTRUCTION,
		},
		customerMessage:
			"The {network} balance is too low for this payment. Top up {network}, then try again.",
		url: "https://senly.dev/docs/errors/insufficient-funds",
	},
	daily_limit_exceeded: {
		code: "daily_limit_exceeded",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message:
			"The payment would take the customer over the daily {network} limit.",
		action:
			"Show the customer message and offer a smaller payment, or a new payment the next day.",
		agent: {
			retry: "new_request",
			needs_customer: true,
			instruction:
				"Do not confirm this payment intent again; create a new payment intent with POST /payment_intents for a smaller amount, or on the next day.",
		},
		customerMessage:
			"This payment is over the daily {network} limit. Pay a smaller amount or try again tomorrow.",
		url: "https://senly.dev/docs/errors/daily-limit-exceeded",
	},
	customer_unreachable: {
		code: "customer_unreachable",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 408,
		message:
			"{network} could not reach the phone, or the customer did not enter a PIN in time.",
		action:
			"Show the customer message on the checkout screen and offer a new attempt.",
		agent: {
			retry: "new_attempt",
			needs_customer: true,
			instruction: NEW_ATTEMPT_INSTRUCTION,
		},
		customerMessage:
			"The phone did not respond to the payment request. Check that it is on and has network, then try again.",
		url: "https://senly.dev/docs/errors/customer-unreachable",
	},
	transaction_expired: {
		code: "transaction_expired",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 408,
		message: "The {network} prompt expired before the customer approved it.",
		action: "Show the customer message and offer a new attempt.",
		agent: {
			retry: "new_attempt",
			needs_customer: true,
			instruction: NEW_ATTEMPT_INSTRUCTION,
		},
		customerMessage:
			"The payment request expired before it was approved. Try again and approve the prompt when it appears.",
		url: "https://senly.dev/docs/errors/transaction-expired",
	},
	transaction_cancelled: {
		code: "transaction_cancelled",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message: "The customer cancelled the {network} prompt on the phone.",
		action: "Show the customer message and let the buyer start a new attempt.",
		agent: {
			retry: "new_attempt",
			needs_customer: true,
			instruction: NEW_ATTEMPT_INSTRUCTION,
		},
		customerMessage:
			"The payment was cancelled on the phone. Start the payment again to pay.",
		url: "https://senly.dev/docs/errors/transaction-cancelled",
	},
	invalid_pin: {
		code: "invalid_pin",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message: "The customer entered the wrong {network} PIN.",
		action: "Show the customer message and offer a new attempt.",
		agent: {
			retry: "new_attempt",
			needs_customer: true,
			instruction: NEW_ATTEMPT_INSTRUCTION,
		},
		customerMessage:
			"The {network} PIN was wrong. Try again with the correct PIN.",
		url: "https://senly.dev/docs/errors/invalid-pin",
	},
	customer_pin_locked: {
		code: "customer_pin_locked",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message: "The customer's {network} security credential is locked.",
		action:
			"Show the customer message and offer a new attempt once the customer has had the {network} PIN unlocked.",
		agent: {
			retry: "new_attempt",
			needs_customer: true,
			instruction: NEW_ATTEMPT_INSTRUCTION,
		},
		customerMessage:
			"The {network} PIN is locked. Contact {network} customer care to unlock it, then try again.",
		url: "https://senly.dev/docs/errors/customer-pin-locked",
	},
	transaction_in_progress: {
		code: "transaction_in_progress",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 409,
		message:
			"{network} is still handling another payment request on this phone.",
		action:
			"Wait 60 seconds for the open request on the phone to finish or expire, then offer a new payment.",
		agent: {
			retry: "after_wait",
			wait_seconds: 60,
			needs_customer: false,
			instruction:
				"Wait 60 seconds for the open {network} request to expire, then create a new payment intent with POST /payment_intents.",
		},
		customerMessage:
			"Another {network} request is open on this phone. Finish or cancel it, then try again.",
		url: "https://senly.dev/docs/errors/transaction-in-progress",
	},
	duplicate_transaction: {
		code: "duplicate_transaction",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 409,
		message: "{network} rejected the request as a copy of one it already has.",
		action:
			"Check the payment intent for the earlier result before sending a new request.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not resend; check GET /payment_intents/:id for the result of the earlier request.",
		},
		customerMessage:
			"This payment request was already sent. Check the phone for the earlier prompt.",
		url: "https://senly.dev/docs/errors/duplicate-transaction",
	},
	merchant_balance_limit_exceeded: {
		code: "merchant_balance_limit_exceeded",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message:
			"The payment would take the merchant account over its {network} balance limit.",
		action:
			"Ask {network} to raise the balance limit of the merchant account, or settle funds out of it, then create a new payment.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry until the merchant account is under its balance limit; then create a new payment intent with POST /payment_intents.",
		},
		customerMessage:
			"The payment could not be completed. Contact the seller to finish the payment.",
		url: "https://senly.dev/docs/errors/merchant-balance-limit-exceeded",
	},
	invalid_phone_number: {
		code: "invalid_phone_number",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message: "{network} rejected the phone number.",
		action:
			"Show the customer message and collect a phone number that can receive {network} payments.",
		agent: {
			retry: "new_attempt",
			needs_customer: true,
			instruction:
				"Do not resend this phone number; confirm a new attempt with POST /payment_intents/:id/confirm once the buyer gives a phone number that can receive {network} payments.",
		},
		customerMessage:
			"This phone number cannot receive {network} payments. Check the number, then try again.",
		url: "https://senly.dev/docs/errors/invalid-phone-number",
	},
	invalid_amount: {
		code: "invalid_amount",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message:
			"The amount is outside the range {network} accepts for one payment.",
		action:
			"Check the amount against the {network} limits, then create a new payment.",
		agent: {
			retry: "new_request",
			needs_customer: false,
			instruction:
				"Do not retry this amount; create a new payment intent with POST /payment_intents for an amount {network} accepts.",
		},
		customerMessage:
			"{network} does not accept this amount. Contact the seller to finish the payment.",
		url: "https://senly.dev/docs/errors/invalid-amount",
	},
	invalid_access_token: {
		code: "invalid_access_token",
		type: ERROR_TYPE.AUTHENTICATION,
		statusCode: 401,
		message: "{network} rejected the access token.",
		action:
			"Check the provider credentials for this environment, then try again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction: FIX_PROVIDER_CREDENTIALS_INSTRUCTION,
		},
		customerMessage:
			"The payment could not be started. Contact the seller to finish the payment.",
		url: "https://senly.dev/docs/errors/invalid-access-token",
	},
	invalid_credentials: {
		code: "invalid_credentials",
		type: ERROR_TYPE.AUTHENTICATION,
		statusCode: 401,
		message: "{network} rejected the provider credentials.",
		action: "Check the provider credentials for this environment.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction: FIX_PROVIDER_CREDENTIALS_INSTRUCTION,
		},
		customerMessage:
			"The payment could not be started. Contact the seller to finish the payment.",
		url: "https://senly.dev/docs/errors/invalid-credentials",
	},
	rate_limit_exceeded: {
		code: "rate_limit_exceeded",
		type: ERROR_TYPE.RATE_LIMIT,
		statusCode: 429,
		message:
			"{network} turned the request away for too many requests in a short time.",
		action:
			"Wait 60 seconds before sending more requests; check the payment status before charging again.",
		agent: {
			retry: "after_wait",
			wait_seconds: 60,
			needs_customer: false,
			instruction:
				"Wait 60 seconds, then check GET /payment_intents/:id before sending any new payment request.",
		},
		customerMessage: "{network} is busy right now. Try again in a minute.",
		url: "https://senly.dev/docs/errors/rate-limit-exceeded",
	},
	provider_unavailable: {
		code: "provider_unavailable",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 503,
		message: "{network} is not accepting requests right now.",
		action:
			"Wait 2 minutes, then check the payment status before charging again.",
		agent: {
			retry: "after_wait",
			wait_seconds: 120,
			needs_customer: false,
			instruction:
				"Wait 120 seconds, then check GET /payment_intents/:id before creating a new payment intent.",
		},
		customerMessage:
			"{network} is not available right now. Try again in a few minutes.",
		url: "https://senly.dev/docs/errors/provider-unavailable",
	},
	provider_timeout: {
		code: "provider_timeout",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 504,
		message: "{network} did not answer the request in time.",
		action:
			"Check the payment status before charging again; create a new payment only if the payment failed.",
		agent: {
			retry: "after_wait",
			wait_seconds: 60,
			needs_customer: false,
			instruction:
				"Wait 60 seconds, then check GET /payment_intents/:id; create a new payment intent only if it reached FAILED.",
		},
		customerMessage:
			"{network} took too long to respond. Try again in a few minutes.",
		url: "https://senly.dev/docs/errors/provider-timeout",
	},
	internal_server_error: {
		code: "internal_server_error",
		type: ERROR_TYPE.API,
		statusCode: 500,
		message: "{network} had an internal error with this request.",
		action:
			"Wait 2 minutes, then check the payment status before charging again.",
		agent: {
			retry: "after_wait",
			wait_seconds: 120,
			needs_customer: false,
			instruction:
				"Wait 120 seconds, then check GET /payment_intents/:id before creating a new payment intent.",
		},
		customerMessage:
			"{network} is not available right now. Try again in a few minutes.",
		url: "https://senly.dev/docs/errors/internal-server-error",
	},
	payment_initiation_failed: {
		code: "payment_initiation_failed",
		type: ERROR_TYPE.API,
		statusCode: 503,
		message: "Senly could not send the payment request to {network}.",
		action:
			"Check the server logs for this payment intent, then confirm the payment again.",
		agent: {
			retry: "same_request",
			needs_customer: false,
			instruction:
				"Confirm the same payment intent again with POST /payment_intents/:id/confirm.",
		},
		customerMessage: "The payment could not be started. Try again.",
		url: "https://senly.dev/docs/errors/payment-initiation-failed",
	},
	payment_method_inactive: {
		code: "payment_method_inactive",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message:
			"The payment provider is inactive on this server, so Senly sent nothing to it.",
		action:
			"Set the provider variables that inspectProviders() reports as missing or invalid, restart the server, then retry the operation.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry until the merchant fixes the provider settings and restarts the server.",
		},
		customerMessage:
			"This payment method is not available for this merchant right now. Another method can be chosen.",
		url: "https://senly.dev/docs/errors/payment-method-inactive",
	},
	reversal_insufficient_balance: {
		code: "reversal_insufficient_balance",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message:
			"The {network} business account balance was too low to reverse this payment.",
		action:
			"Top up the {network} business account, then refund the payment again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry until the {network} business account is topped up; then retry the refund with POST /refunds/:id/process.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/reversal-insufficient-balance",
	},
	payout_insufficient_balance: {
		code: "payout_insufficient_balance",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message:
			"The {network} business account balance was too low to send this payout.",
		action:
			"Top up the {network} business account that sends payouts, then send the payout again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry until the {network} business account is topped up; then send the payout again.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYOUT_MESSAGE,
		url: "https://senly.dev/docs/errors/payout-insufficient-balance",
	},
	payout_limit_exceeded: {
		code: "payout_limit_exceeded",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message:
			"The payout would pass a daily or balance limit of the {network} business account or the recipient.",
		action:
			"Send a smaller payout, or send it again once the limit no longer applies.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry this amount today; send a smaller payout, or send it again on the next day.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYOUT_MESSAGE,
		url: "https://senly.dev/docs/errors/payout-limit-exceeded",
	},
	refund_transfer_invalid: {
		code: "refund_transfer_invalid",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message:
			"The {network} transfer attached to the refund does not match it; details.field names the part that differs.",
		action:
			"Send the refund again from the receiving account to the refund destination, then attach that transfer.",
		agent: {
			retry: "new_request",
			needs_customer: false,
			instruction:
				"Attach a transfer that matches the refund with POST /refunds/:id/process.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/refund-transfer-invalid",
	},
	refund_transfer_reverted: {
		code: "refund_transfer_reverted",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message:
			"The {network} transfer attached to the refund reverted and moved no funds.",
		action: "Send the refund again on {network}, then attach the new transfer.",
		agent: {
			retry: "new_request",
			needs_customer: false,
			instruction: "Attach the new transfer with POST /refunds/:id/process.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/refund-transfer-reverted",
	},
	refund_transfer_not_found: {
		code: "refund_transfer_not_found",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message:
			"Senly did not find the {network} transfer attached to the refund within 24 hours.",
		action:
			"Look up the transaction reference on {network}, then attach the transfer that sent the refund.",
		agent: {
			retry: "new_request",
			needs_customer: false,
			instruction:
				"Attach the transfer that sent the refund with POST /refunds/:id/process.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/refund-transfer-not-found",
	},
	send_state_unreadable: {
		code: "send_state_unreadable",
		type: ERROR_TYPE.API,
		statusCode: 409,
		message:
			"Senly cannot read the send state for this payment or refund. The provider may already have received it.",
		action:
			"Check the original transaction with the provider before repairing the send state. Do not send it again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Report the record ID to an operator. Do not start another payment or refund.",
		},
		customerMessage:
			"Contact the seller to check the payment before trying again.",
		url: "https://senly.dev/docs/errors/send-state-unreadable",
	},
	unknown_error: {
		code: "unknown_error",
		type: ERROR_TYPE.API,
		statusCode: 500,
		message: "{network} returned a result code Senly does not recognise.",
		action:
			"Look up provider_code in the {network} result codes, then check the payment in the {network} portal before trying again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry; check GET /payment_intents/:id and the {network} portal before charging again.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYMENT_MESSAGE,
		url: "https://senly.dev/docs/errors/unknown-error",
	},
	initiator_rejected: {
		code: "initiator_rejected",
		type: ERROR_TYPE.AUTHENTICATION,
		statusCode: 401,
		message: "{network} rejected the initiator name or security credential.",
		action:
			"Check the {network} initiator name and security credential for this environment, then refund the payment again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry; correct the {network} initiator name and security credential, then retry the refund with POST /refunds/:id/process.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/initiator-rejected",
	},
	security_credential_locked: {
		code: "security_credential_locked",
		type: ERROR_TYPE.AUTHENTICATION,
		statusCode: 401,
		message: "{network} has locked the initiator's security credential.",
		action:
			"Have the provider unlock the initiator, then refund the payment again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry until the provider unlocks the initiator; then retry the refund with POST /refunds/:id/process.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/security-credential-locked",
	},
	reversal_not_accepted: {
		code: "reversal_not_accepted",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message: "{network} did not accept the reversal request.",
		action:
			"Look up provider_code in the {network} result codes, then refund the payment again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry until the cause named by provider_code is fixed; then retry the refund with POST /refunds/:id/process.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/reversal-not-accepted",
	},
	reversal_outcome_unknown: {
		code: "reversal_outcome_unknown",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message:
			"{network} did not confirm whether it received the reversal request.",
		action:
			"Check the {network} portal for the reversal before refunding the payment again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Check GET /refunds/:id until it reaches a final state; never create another refund for this payment while it is PROCESSING.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/reversal-outcome-unknown",
	},
	reversal_no_response: {
		code: "reversal_no_response",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message:
			"The simulated reversal got no response, and its test clock was deleted.",
		action:
			"Create the refund again on a clock with a success outcome queued to test a reversal that settles.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry; this refund belonged to a deleted test clock.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/reversal-no-response",
	},
	reversal_unconfirmed: {
		code: "reversal_unconfirmed",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message:
			"Senly sent the reversal request, but {network} returned no reference and no result within 24 hours.",
		action:
			"Find the reversal of the payment's {network} receipt in the {network} business portal before refunding the payment again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not create another refund for this payment; report the refund id to an operator, who checks the {network} business portal.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/reversal-unconfirmed",
	},
	reversal_result_unapplied: {
		code: "reversal_result_unapplied",
		type: ERROR_TYPE.API,
		statusCode: 500,
		message:
			"{network} reported the reversal result, but Senly failed to apply it to the refund on every attempt.",
		action:
			"Read the app log for the refund id and fix the failure; the next refund status check requests the result again and settles the refund.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not create another refund for this payment; check GET /refunds/:id until it reaches a final state, and report the refund id to an operator if it stays PROCESSING.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/reversal-result-unapplied",
	},
	reversal_claimed_by_another_refund: {
		code: "reversal_claimed_by_another_refund",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message:
			"{network} reported the payment reversed, but another refund on the payment sent its own reversal request or already settled.",
		action:
			"Match the payment's reversal in the {network} business portal to one refund; when the reversal belongs to the other refund, cancel this one with POST /refunds/:id/cancel.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not create another refund for this payment; report the refund id to an operator, who matches the reversal in the {network} business portal.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/reversal-claimed-by-another-refund",
	},
	reversal_settled_by_another_refund: {
		code: "reversal_settled_by_another_refund",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message:
			"{network} settled the payment's reversal for another refund on the payment, and this refund's reversal request moved no money.",
		action:
			"Retry the refund with POST /refunds/:id/process when the customer is still owed its amount, or cancel it with POST /refunds/:id/cancel.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry automatically; report the refund id to an operator, who decides whether the customer is still owed its amount.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/reversal-settled-by-another-refund",
	},
	reversal_late_success: {
		code: "reversal_late_success",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message:
			"{network} reported this refund's reversal succeeded after the refund was canceled or sent to {network} again.",
		action:
			"Find the reversal in the {network} business portal and record the refunded amount; the ledger has no entry for it.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not create another refund for this payment; report the refund id to an operator, who checks the {network} business portal.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/reversal-late-success",
	},
	reversal_amount_mismatch: {
		code: "reversal_amount_mismatch",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message:
			"{network} reported a reversal amount that differs from the amount Senly requested.",
		action:
			"Compare the reversal in the {network} business portal with the refund amount and record the difference; the ledger has no entry for this reversal.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not create another refund for this payment; report the refund id to an operator, who checks the {network} business portal.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/reversal-amount-mismatch",
	},
	reversal_missing_transaction: {
		code: "reversal_missing_transaction",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message: "The original payment has no {network} transaction to reverse.",
		action:
			"Check that the payment succeeded through {network} before refunding it.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry; refund only payment intents that reached SUCCEEDED through {network}.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/reversal-missing-transaction",
	},
	refund_exceeds_refundable: {
		code: "refund_exceeds_refundable",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message:
			"The refund is larger than the amount left to refund on the original payment.",
		action:
			"Refund at most the amount left on the payment, then create the refund again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry this refund; create a new refund with POST /refunds for at most the amount left on the payment.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/refund-exceeds-refundable",
	},
	reversal_receipt_not_found: {
		code: "reversal_receipt_not_found",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 404,
		message:
			"Senly did not find the {network} receipt for this payment within 48 hours.",
		action: "Reverse the payment by hand in the {network} business portal.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry; the payment can only be reversed in the {network} business portal.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/reversal-receipt-not-found",
	},
	refund_initiation_failed: {
		code: "refund_initiation_failed",
		type: ERROR_TYPE.API,
		statusCode: 503,
		message: "Senly could not send the reversal request to {network}.",
		action:
			"Check the server logs for this refund, then refund the payment again.",
		agent: {
			retry: "same_request",
			needs_customer: false,
			instruction: "Retry the same refund with POST /refunds/:id/process.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/refund-initiation-failed",
	},
	payout_initiator_rejected: {
		code: "payout_initiator_rejected",
		type: ERROR_TYPE.AUTHENTICATION,
		statusCode: 401,
		message:
			"{network} rejected the initiator name or security credential for the payout.",
		action:
			"Check the {network} payout initiator name and security credential for this environment, then send the payout again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry; correct the {network} payout initiator name and security credential, then send the payout again.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYOUT_MESSAGE,
		url: "https://senly.dev/docs/errors/payout-initiator-rejected",
	},
	payout_credential_locked: {
		code: "payout_credential_locked",
		type: ERROR_TYPE.AUTHENTICATION,
		statusCode: 401,
		message:
			"{network} has locked the security credential of the payout initiator.",
		action:
			"Have the provider unlock the initiator, then send the payout again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry until the provider unlocks the initiator; then send the payout again.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYOUT_MESSAGE,
		url: "https://senly.dev/docs/errors/payout-credential-locked",
	},
	payout_not_accepted: {
		code: "payout_not_accepted",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message: "{network} did not accept the payout request.",
		action:
			"Look up provider_code in the {network} result codes, fix the cause, then send the payout again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry until the cause named by provider_code is fixed; then send the payout again.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYOUT_MESSAGE,
		url: "https://senly.dev/docs/errors/payout-not-accepted",
	},
	payout_amount_rejected: {
		code: "payout_amount_rejected",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message:
			"The payout amount is outside the range {network} accepts for one transfer.",
		action:
			"Send the payout again with an amount inside the limits of the {network} business account.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry this amount; send a new payout for an amount {network} accepts.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYOUT_MESSAGE,
		url: "https://senly.dev/docs/errors/payout-amount-rejected",
	},
	payout_recipient_rejected: {
		code: "payout_recipient_rejected",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message:
			"{network} rejected the phone number that should receive the payout.",
		action:
			"Check that the recipient phone number belongs to a registered {network} customer, then send the payout again.",
		agent: {
			retry: "none",
			needs_customer: true,
			instruction:
				"Do not retry this phone number; collect an {network} number from the customer, then send a new payout.",
		},
		customerMessage:
			"The payout could not be sent to this phone number. Check the number, then contact the seller.",
		url: "https://senly.dev/docs/errors/payout-recipient-rejected",
	},
	payout_initiation_failed: {
		code: "payout_initiation_failed",
		type: ERROR_TYPE.API,
		statusCode: 503,
		message: "Senly could not send the payout request to {network}.",
		action:
			"Check the server logs for this payout, then create a new payout for the recipient.",
		agent: {
			retry: "new_request",
			needs_customer: false,
			instruction:
				"Create a new payout with a new Idempotency-Key after checking that GET /payouts/:id is FAILED.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYOUT_MESSAGE,
		url: "https://senly.dev/docs/errors/payout-initiation-failed",
	},
	payout_outcome_unknown: {
		code: "payout_outcome_unknown",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message:
			"{network} did not confirm whether it received the payout request.",
		action:
			"Wait for the status check that Senly runs on the payout; check the {network} portal before paying the recipient again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Check GET /payouts/:id until it reaches a final state; never create another payout for the same recipient and amount while it is PROCESSING.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYOUT_MESSAGE,
		url: "https://senly.dev/docs/errors/payout-outcome-unknown",
	},
	payout_result_unapplied: {
		code: "payout_result_unapplied",
		type: ERROR_TYPE.API,
		statusCode: 500,
		message:
			"{network} reported the payout result, but Senly did not apply it to the payout.",
		action:
			"Read the app log for the payout id and fix the failure; the next payout status check requests the result again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not create another payout for the same recipient and amount; check GET /payouts/:id until it reaches a final state, and report the payout id to an operator if it stays PROCESSING.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYOUT_MESSAGE,
		url: "https://senly.dev/docs/errors/payout-result-unapplied",
	},
	payout_late_success: {
		code: "payout_late_success",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message:
			"{network} reported this payout paid after the payout was canceled.",
		action:
			"Find the payment in the {network} business portal; the ledger records the money that left the payout account.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not create another payout for the same recipient and amount; report the payout id to an operator, who checks the {network} business portal.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYOUT_MESSAGE,
		url: "https://senly.dev/docs/errors/payout-late-success",
	},
	payout_amount_mismatch: {
		code: "payout_amount_mismatch",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message:
			"{network} reported a paid amount that differs from the amount of the payout.",
		action:
			"Compare the payment in the {network} business portal with the payout amount and record the difference; the payout stays PROCESSING.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not create another payout for the same recipient and amount; report the payout id to an operator, who checks the {network} business portal.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYOUT_MESSAGE,
		url: "https://senly.dev/docs/errors/payout-amount-mismatch",
	},
	payout_no_response: {
		code: "payout_no_response",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message:
			"The simulated payout got no response, and its test clock was deleted.",
		action:
			"Create the payout again on a clock with a success outcome queued to test a payout that settles.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry; this payout belonged to a deleted test clock.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYOUT_MESSAGE,
		url: "https://senly.dev/docs/errors/payout-no-response",
	},
	account_balance_initiator_rejected: {
		code: "account_balance_initiator_rejected",
		type: ERROR_TYPE.AUTHENTICATION,
		statusCode: 401,
		message:
			"{network} rejected the initiator name or security credential for the account balance query.",
		action:
			"Check the {network} initiator name and security credential for this environment, then query the balance again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry; correct the {network} initiator name and security credential, then query the balance again.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYMENT_MESSAGE,
		url: "https://senly.dev/docs/errors/account-balance-initiator-rejected",
	},
	account_balance_credential_locked: {
		code: "account_balance_credential_locked",
		type: ERROR_TYPE.AUTHENTICATION,
		statusCode: 401,
		message:
			"{network} has locked the security credential of the initiator that queries the account balance.",
		action:
			"Have the provider unlock the initiator, then query the balance again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry until the provider unlocks the initiator; then query the balance again.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYMENT_MESSAGE,
		url: "https://senly.dev/docs/errors/account-balance-credential-locked",
	},
	account_balance_not_accepted: {
		code: "account_balance_not_accepted",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message: "{network} did not accept the account balance query.",
		action:
			"Look up provider_code in the {network} result codes, fix the cause, then query the balance again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry until the cause named by provider_code is fixed; then query the balance again.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYMENT_MESSAGE,
		url: "https://senly.dev/docs/errors/account-balance-not-accepted",
	},
} as const satisfies {
	readonly [Code in ServedPaymentErrorCode]?: PaymentErrorDefinition<Code>;
};

for (const definition of Object.values(PAYMENT_ERROR_DEFINITIONS)) {
	Object.freeze(definition.agent);
	Object.freeze(definition);
}
Object.freeze(PAYMENT_ERROR_DEFINITIONS);

export type PaymentErrorCode = keyof typeof PAYMENT_ERROR_DEFINITIONS;

/** A core payment error's definition with the provider's wording applied and `{network}` filled in. */
export const renderPaymentErrorDefinition = <Code extends PaymentErrorCode>(
	code: Code,
	networkName: string,
	wording?: ProviderErrors["wording"],
): PaymentErrorDefinition<Code> => {
	const definition: PaymentErrorDefinition<PaymentErrorCode> =
		PAYMENT_ERROR_DEFINITIONS[code];
	const override = wording?.[code];
	const fill = (text: string) => text.replaceAll("{network}", networkName);
	return {
		...definition,
		code,
		message: fill(override?.message ?? definition.message),
		action: fill(override?.action ?? definition.action),
		agent: {
			...definition.agent,
			instruction: fill(
				override?.agentInstruction ?? definition.agent.instruction,
			),
		},
		customerMessage: fill(
			override?.customerMessage ?? definition.customerMessage,
		),
	};
};
