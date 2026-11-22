import type {
	PaymentErrorCode,
	ProviderErrors,
} from "../../payment-error-definitions";
import {
	DARAJA_ACCOUNT_BALANCE_ERROR_CODES,
	DARAJA_B2C_ERROR_CODES,
	DARAJA_ERROR_CODES,
	DARAJA_REVERSAL_ERROR_CODES,
} from "./error-codes";
import {
	type CanonicalDarajaErrorCode,
	DARAJA_ERROR_REGISTRY,
} from "./registry";

/** The payment network name core wording fills into `{network}` for M-PESA. */
export const MPESA_NETWORK = "M-PESA";

const MPESA_ERROR_CODES = [
	"invalid_request_payload",
	"resource_not_found",
	"test_clocks_disabled",
	"missing_parameter",
	"urls_already_registered",
	"provider_outcome_unknown",
	"send_state_unreadable",
	"payment_status_unknown",
	"initiator_rejected",
	"security_credential_locked",
	"reversal_not_accepted",
	"reversal_outcome_unknown",
	"reversal_no_response",
	"reversal_unconfirmed",
	"reversal_result_unapplied",
	"reversal_claimed_by_another_refund",
	"reversal_settled_by_another_refund",
	"reversal_late_success",
	"reversal_amount_mismatch",
	"reversal_missing_transaction",
	"refund_exceeds_refundable",
	"reversal_receipt_not_found",
	"refund_initiation_failed",
	"payout_initiator_rejected",
	"payout_credential_locked",
	"payout_not_accepted",
	"payout_amount_rejected",
	"payout_recipient_rejected",
	"payout_initiation_failed",
	"payout_outcome_unknown",
	"payout_result_unapplied",
	"payout_late_success",
	"payout_amount_mismatch",
	"payout_no_response",
	"account_balance_initiator_rejected",
	"account_balance_credential_locked",
	"account_balance_not_accepted",
] as const satisfies readonly Exclude<
	CanonicalDarajaErrorCode,
	PaymentErrorCode
>[];

export type MpesaErrorCode = (typeof MPESA_ERROR_CODES)[number];

/** The payment errors only M-PESA raises, keyed by code. */
// SAFETY: the entries are built from MPESA_ERROR_CODES, so the object holds exactly those keys.
export const MPESA_ERROR_DEFINITIONS = Object.fromEntries(
	MPESA_ERROR_CODES.map((code) => [code, DARAJA_ERROR_REGISTRY[code]]),
) as { readonly [K in MpesaErrorCode]: (typeof DARAJA_ERROR_REGISTRY)[K] };

const FIX_DARAJA_KEYS_INSTRUCTION =
	"Do not retry; correct DARAJA_CONSUMER_KEY and DARAJA_CONSUMER_SECRET for this environment, then confirm the payment intent again with POST /payment_intents/:id/confirm.";

/** M-PESA's result code maps, its fallback code, its own error definitions and the wording it puts on core errors. */
export const MPESA_PROVIDER_ERRORS = {
	codes: {
		collect: DARAJA_ERROR_CODES,
		refund: DARAJA_REVERSAL_ERROR_CODES,
		payout: DARAJA_B2C_ERROR_CODES,
		balance: DARAJA_ACCOUNT_BALANCE_ERROR_CODES,
	},
	fallback: "unknown_error",
	definitions: MPESA_ERROR_DEFINITIONS,
	wording: {
		customer_pin_locked: {
			customerMessage:
				"The M-PESA PIN is locked. Call Safaricom Customer Care on 100 or 200 to unlock it, then try again.",
		},
		merchant_balance_limit_exceeded: {
			message:
				"The payment would take the Pay Bill or Till Number over its M-PESA balance limit.",
			action:
				"Ask Safaricom to raise the balance limit of the Pay Bill or Till Number, or settle funds out of it, then create a new payment.",
			agentInstruction:
				"Do not retry until the Pay Bill or Till Number is under its balance limit; then create a new payment intent with POST /payment_intents.",
		},
		invalid_phone_number: {
			action:
				"Show the customer message and collect a Safaricom number in the format 2547XXXXXXXX or 2541XXXXXXXX.",
			agentInstruction:
				"Do not resend this phone number; create a new payment intent with POST /payment_intents once the buyer gives a Safaricom number in the format 2547XXXXXXXX or 2541XXXXXXXX.",
		},
		invalid_amount: {
			action:
				"Check the amount against the M-PESA limits for this till or paybill, then create a new payment.",
		},
		invalid_access_token: {
			action:
				"Check the Daraja consumer key and secret for this environment, then try again.",
			agentInstruction: FIX_DARAJA_KEYS_INSTRUCTION,
		},
		invalid_credentials: {
			message: "M-PESA rejected the Daraja credentials.",
			action:
				"Check the consumer key, consumer secret, shortcode and passkey for this environment.",
			agentInstruction: FIX_DARAJA_KEYS_INSTRUCTION,
		},
		unknown_error: {
			action:
				"Look up provider_code in the Daraja result codes, then check the payment in the M-PESA portal before trying again.",
		},
	},
} as const satisfies ProviderErrors<MpesaErrorCode>;
