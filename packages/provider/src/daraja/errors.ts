import {
	type PaymentErrorCode,
	type PaymentErrorWording,
	type PaymentErrorDefinition,
	renderPaymentErrorDefinition,
	type ServedPaymentErrorCode,
	type PaymentErrorSource,
	type ProviderErrors,
} from "@senly/errors";
import { ERROR_TYPE } from "@senly/shared";

import { defineProviderError } from "../index";
import { apiErrorFactories } from "./api/responses";
import { INVALID_TOKEN, PROVIDER_ID } from "./api/settings";

const CORRECT_CREDENTIALS_INSTRUCTION =
	"Do not retry; correct DARAJA_CONSUMER_KEY and DARAJA_CONSUMER_SECRET for this environment, then confirm the payment intent again with POST /payment_intents/:id/confirm.";

const wording = {
	send_state_unreadable: {
		message:
			"Senly cannot tell if M-PESA already received this payment or refund. The send state on the record is unreadable. Senly sent nothing.",
		action:
			"Find the payment or refund in the M-PESA business portal. Then repair provider_metadata on the record before Senly sends again.",
		agentInstruction:
			"Do not create another payment or refund for this record. Report its id to an operator. The operator finds it in the M-PESA business portal.",
		customerMessage:
			"The payment could not be started. Contact the seller to finish the payment.",
	},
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
		agentInstruction: CORRECT_CREDENTIALS_INSTRUCTION,
	},
	invalid_credentials: {
		message: "M-PESA rejected the Daraja credentials.",
		action:
			"Check the consumer key, consumer secret, shortcode and passkey for this environment.",
		agentInstruction: CORRECT_CREDENTIALS_INSTRUCTION,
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
		action: "Have Safaricom unlock the initiator, then send the payout again.",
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
} satisfies Partial<Record<PaymentErrorCode, PaymentErrorWording>>;

const WAIT_FOR_FINAL_STATE_INSTRUCTION =
	"Check GET /payment_intents/:id until it reaches a final state; never charge again while PROCESSING.";

const MPESA_ERROR_DEFINITIONS = {
	invalid_request_payload: {
		code: "invalid_request_payload",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message: "M-PESA rejected a field in the payment request.",
		action:
			"Check the shortcode, amount, account reference and callback URL sent to M-PESA, then try again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry; correct DARAJA_BUSINESS_SHORT_CODE, the account reference or the callback URL, then confirm the payment intent again with POST /payment_intents/:id/confirm.",
		},
		customerMessage:
			"The payment could not be started. Contact the seller to finish the payment.",
		url: "https://senly.dev/docs/errors/invalid-request-payload",
	},
	resource_not_found: {
		code: "resource_not_found",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 404,
		message: "M-PESA could not find the requested resource.",
		action:
			"Check that the Daraja environment, sandbox or production, matches the credentials in use.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry; point the app at the Daraja environment that matches DARAJA_CONSUMER_KEY, then confirm the payment intent again with POST /payment_intents/:id/confirm.",
		},
		customerMessage:
			"The payment could not be started. Contact the seller to finish the payment.",
		url: "https://senly.dev/docs/errors/resource-not-found",
	},
	missing_parameter: {
		code: "missing_parameter",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message: "M-PESA rejected the payment request for a missing field.",
		action:
			"Check that the shortcode, passkey and callback URL are set for this environment, then try again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry; set DARAJA_BUSINESS_SHORT_CODE, DARAJA_PASS_KEY and the callback URL, then confirm the payment intent again with POST /payment_intents/:id/confirm.",
		},
		customerMessage:
			"The payment could not be started. Contact the seller to finish the payment.",
		url: "https://senly.dev/docs/errors/missing-parameter",
	},
	urls_already_registered: {
		code: "urls_already_registered",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 409,
		message: "Callback URLs are already registered for this shortcode.",
		action:
			"Keep the registered URLs, or have Safaricom remove them before registering new ones.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not register the callback URLs again; the registered URLs stay in use.",
		},
		customerMessage:
			"The payment could not be started. Contact the seller to finish the payment.",
		url: "https://senly.dev/docs/errors/urls-already-registered",
	},
	provider_outcome_unknown: {
		code: "provider_outcome_unknown",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message: "M-PESA did not confirm whether it received the payment request.",
		action:
			"Wait for the payment to settle: a callback for the prompt is verified with an STK query, and without one the payment fails after 5 minutes. Do not send another request until then.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction: WAIT_FOR_FINAL_STATE_INSTRUCTION,
		},
		customerMessage:
			"The payment result is not known yet. Check the phone for an M-PESA message before paying again.",
		url: "https://senly.dev/docs/errors/provider-outcome-unknown",
	},
	payment_status_unknown: {
		code: "payment_status_unknown",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 504,
		message:
			"M-PESA has not reported a final result for this payment after repeated status checks.",
		action: "Check the payment in the M-PESA portal before charging again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction: WAIT_FOR_FINAL_STATE_INSTRUCTION,
		},
		customerMessage:
			"The payment result is not known yet. Check the phone for an M-PESA message before paying again.",
		url: "https://senly.dev/docs/errors/payment-status-unknown",
	},
} as const satisfies {
	readonly [K in ServedPaymentErrorCode]?: PaymentErrorDefinition<K>;
};

type MpesaErrorCode = keyof typeof MPESA_ERROR_DEFINITIONS;

const MPESA_NETWORK = "M-PESA";

function standardError<C extends PaymentErrorCode>(code: C) {
	return renderPaymentErrorDefinition(code, MPESA_NETWORK, wording);
}

const FALLBACK_ERROR = "unknownError";
const paymentErrors = defineProviderError(
	PROVIDER_ID,
	{
		invalidAccessToken: {
			...standardError("invalid_access_token"),
			match: {
				collect: Object.values(INVALID_TOKEN),
				refund: [INVALID_TOKEN.stkAndReversal],
				balance: [INVALID_TOKEN.balance],
			},
		},
		invalidCredentials: {
			...standardError("invalid_credentials"),
			match: {
				collect: ["400.008.01", "400.008.02", "404.001.04", "18", "20"],
			},
		},
		missingParameter: {
			...MPESA_ERROR_DEFINITIONS.missing_parameter,
			match: { collect: ["400.003.02", "24"] },
		},
		invalidRequestPayload: {
			...MPESA_ERROR_DEFINITIONS.invalid_request_payload,
			match: { collect: ["400.002.05", "25", "1025", "2028", "SFC_IC0003"] },
		},
		invalidPin: {
			...standardError("invalid_pin"),
			match: { collect: ["2001"] },
		},
		invalidPhoneNumber: {
			...standardError("invalid_phone_number"),
			match: { collect: ["400.002.02"] },
		},
		rateLimitExceeded: {
			...standardError("rate_limit_exceeded"),
			match: { collect: ["500.003.03", "100000011", "100000002", "429"] },
		},
		insufficientFunds: {
			...standardError("insufficient_funds"),
			match: { collect: ["1"] },
		},
		invalidAmount: {
			...standardError("invalid_amount"),
			match: { collect: ["2", "3"], refund: ["2"] },
		},
		dailyLimitExceeded: {
			...standardError("daily_limit_exceeded"),
			match: { collect: ["4"] },
		},
		transactionCancelled: {
			...standardError("transaction_cancelled"),
			match: { collect: ["1032"] },
		},
		customerUnreachable: {
			...standardError("customer_unreachable"),
			match: { collect: ["1037"] },
		},
		transactionInProgress: {
			...standardError("transaction_in_progress"),
			match: { collect: ["1001", "500.001.1001"] },
		},
		transactionExpired: {
			...standardError("transaction_expired"),
			match: { collect: ["1019"] },
		},
		internalServerError: {
			...standardError("internal_server_error"),
			match: { collect: ["500.003.1001", "17", "100000004", "405.001", "500"] },
		},
		urlsAlreadyRegistered: {
			...MPESA_ERROR_DEFINITIONS.urls_already_registered,
			match: { collect: ["urls_already_registered"] },
		},
		providerUnavailable: {
			...standardError("provider_unavailable"),
			match: {
				collect: [
					"500.003.02",
					"9999",
					"00.002.1001",
					"26",
					"100000001",
					"502",
					"503",
				],
			},
		},
		providerTimeout: {
			...standardError("provider_timeout"),
			match: { collect: ["1055", "504"] },
		},
		duplicateTransaction: {
			...standardError("duplicate_transaction"),
			match: { collect: ["15", "500.002.1001"], payout: ["500.002.1001"] },
		},
		merchantBalanceLimitExceeded: {
			...standardError("merchant_balance_limit_exceeded"),
			match: { collect: ["8"] },
		},
		customerPinLocked: {
			...standardError("customer_pin_locked"),
			match: { collect: ["8006"] },
		},
		resourceNotFound: {
			...MPESA_ERROR_DEFINITIONS.resource_not_found,
			match: { collect: ["404.001.01", "404.003.01"] },
		},
		reversalInsufficientBalance: {
			...standardError("reversal_insufficient_balance"),
			match: { refund: ["1"] },
		},
		initiatorRejected: {
			...standardError("initiator_rejected"),
			match: { refund: ["2001", "21", "2028"] },
		},
		securityCredentialLocked: {
			...standardError("security_credential_locked"),
			match: { refund: ["8006"] },
		},
		reversalNotAccepted: {
			...standardError("reversal_not_accepted"),
			match: { refund: ["11", "2006"] },
		},
		refundExceedsRefundable: {
			...standardError("refund_exceeds_refundable"),
			match: { refund: ["R000001"] },
		},
		reversalMissingTransaction: {
			...standardError("reversal_missing_transaction"),
			match: { refund: ["R000002"] },
		},
		payoutInsufficientBalance: {
			...standardError("payout_insufficient_balance"),
			match: { payout: ["1"] },
		},
		payoutAmountRejected: {
			...standardError("payout_amount_rejected"),
			match: { payout: ["2", "3"] },
		},
		payoutLimitExceeded: {
			...standardError("payout_limit_exceeded"),
			match: { payout: ["4", "8"] },
		},
		payoutNotAccepted: {
			...standardError("payout_not_accepted"),
			match: { payout: ["11", "2006", "2028"] },
		},
		payoutInitiatorRejected: {
			...standardError("payout_initiator_rejected"),
			match: { payout: ["21", "2001", "SFC_IC0003"] },
		},
		payoutRecipientRejected: {
			...standardError("payout_recipient_rejected"),
			match: { payout: ["2040"] },
		},
		payoutCredentialLocked: {
			...standardError("payout_credential_locked"),
			match: { payout: ["8006"] },
		},
		accountBalanceNotAccepted: {
			...standardError("account_balance_not_accepted"),
			match: { balance: ["11", "2006", "2028"] },
		},
		accountBalanceInitiatorRejected: {
			...standardError("account_balance_initiator_rejected"),
			match: { balance: ["21", "2001", "SFC_IC0003"] },
		},
		accountBalanceCredentialLocked: {
			...standardError("account_balance_credential_locked"),
			match: { balance: ["8006"] },
		},
		testClocksDisabled: standardError("test_clocks_disabled"),
		providerOutcomeUnknown: MPESA_ERROR_DEFINITIONS.provider_outcome_unknown,
		sendStateUnreadable: standardError("send_state_unreadable"),
		paymentStatusUnknown: MPESA_ERROR_DEFINITIONS.payment_status_unknown,
		unknownError: standardError("unknown_error"),
	},
	{ fallback: FALLBACK_ERROR },
);

export { API_ERROR_CODES as DARAJA_API_ERROR_CODES } from "./api/responses";
export {
	apiErrorFactories as darajaApiErrors,
	MPESA_ERROR_DEFINITIONS,
	MPESA_NETWORK,
	type MpesaErrorCode,
};

export const {
	collect: DARAJA_COLLECT_ERROR_CODES,
	refund: DARAJA_REVERSAL_ERROR_CODES,
	payout: DARAJA_B2C_ERROR_CODES,
	balance: DARAJA_ACCOUNT_BALANCE_ERROR_CODES,
} = paymentErrors.codes;

export const MPESA_PROVIDER_ERRORS = {
	providerId: paymentErrors.providerId,
	codes: paymentErrors.codes,
	apiGuidance: Object.freeze({
		...paymentErrors.apiGuidance,
		...apiErrorFactories.apiGuidance,
	}),
	fallback: paymentErrors[FALLBACK_ERROR]().code,
	definitions: MPESA_ERROR_DEFINITIONS,
	wording,
} as const satisfies ProviderErrors<MpesaErrorCode>;

export const darajaErrors = Object.freeze({
	...paymentErrors,
	...MPESA_PROVIDER_ERRORS,
});

export const MPESA_ERROR_SOURCE = {
	networkName: MPESA_NETWORK,
	errors: MPESA_PROVIDER_ERRORS,
} satisfies PaymentErrorSource;
