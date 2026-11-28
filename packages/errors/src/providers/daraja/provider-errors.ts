import type {
	PaymentErrorSource,
	ProviderErrors,
} from "../../payment-error-definitions";
import { MPESA_ERROR_DEFINITIONS, type MpesaErrorCode } from "./definitions";
import {
	DARAJA_ACCOUNT_BALANCE_ERROR_CODES,
	DARAJA_B2C_ERROR_CODES,
	DARAJA_ERROR_CODES,
	DARAJA_REVERSAL_ERROR_CODES,
} from "./error-codes";

export { MPESA_ERROR_DEFINITIONS, type MpesaErrorCode };

/** The payment network name core wording fills into `{network}` for M-PESA. */
export const MPESA_NETWORK = "M-PESA";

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
		initiator_rejected: {
			action:
				"Check the Daraja initiator name and security credential for this environment, then refund the payment again.",
			agentInstruction:
				"Do not retry; correct DARAJA_INITIATOR_NAME and DARAJA_SECURITY_CREDENTIAL, then retry the refund with POST /refunds/:id/process.",
		},
		security_credential_locked: {
			action:
				"Have Safaricom unlock the initiator, then refund the payment again.",
			agentInstruction:
				"Do not retry until Safaricom unlocks the initiator; then retry the refund with POST /refunds/:id/process.",
		},
		reversal_not_accepted: {
			action:
				"Look up provider_code in the Daraja result codes, then refund the payment again.",
		},
		payout_initiator_rejected: {
			action:
				"Check the Daraja B2C initiator name and security credential for this environment, then send the payout again.",
			agentInstruction:
				"Do not retry; correct DARAJA_B2C_INITIATOR_NAME and DARAJA_B2C_SECURITY_CREDENTIAL, then send the payout again.",
		},
		payout_credential_locked: {
			action:
				"Have Safaricom unlock the initiator, then send the payout again.",
			agentInstruction:
				"Do not retry until Safaricom unlocks the initiator; then send the payout again.",
		},
		payout_not_accepted: {
			action:
				"Look up provider_code in the Daraja B2C result codes, fix the cause, then send the payout again.",
		},
		payout_outcome_unknown: {
			action:
				"Wait for the Transaction Status check that Senly runs on the payout; check the M-PESA portal before paying the recipient again.",
		},
		payout_late_success: {
			action:
				"Find the payment in the M-PESA business portal; the ledger records the money that left the B2C account.",
		},
		account_balance_initiator_rejected: {
			action:
				"Check the Daraja initiator name and security credential for this environment, then query the balance again.",
			agentInstruction:
				"Do not retry; correct the Daraja initiator name and security credential, then query the balance again.",
		},
		account_balance_credential_locked: {
			action:
				"Have Safaricom unlock the initiator, then query the balance again.",
			agentInstruction:
				"Do not retry until Safaricom unlocks the initiator; then query the balance again.",
		},
		account_balance_not_accepted: {
			action:
				"Look up provider_code in the Daraja Account Balance result codes, fix the cause, then query the balance again.",
		},
		unknown_error: {
			action:
				"Look up provider_code in the Daraja result codes, then check the payment in the M-PESA portal before trying again.",
		},
	},
} as const satisfies ProviderErrors<MpesaErrorCode>;

/** M-PESA's payment error wording source. */
export const MPESA_ERROR_SOURCE: PaymentErrorSource = {
	networkName: MPESA_NETWORK,
	errors: MPESA_PROVIDER_ERRORS,
};
