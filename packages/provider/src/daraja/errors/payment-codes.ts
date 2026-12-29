import {
	type PaymentErrorCode,
	type PaymentErrorDefinition,
	renderPaymentErrorDefinition,
	type ServedPaymentErrorCode,
} from "@senly/errors";
import { ERROR_TYPE } from "@senly/shared";

import { defineProviderError } from "../../index";
import { INVALID_TOKEN, PROVIDER_ID } from "../protocol/settings";
import { wording } from "./messages";

const WAIT_FOR_FINAL_STATE_INSTRUCTION =
	"Check GET /payment_intents/:id until it reaches a final state; never charge again while PROCESSING.";

/** The payment errors only M-PESA raises, keyed by code. */
export const MPESA_ERROR_DEFINITIONS = {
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

export type MpesaErrorCode = keyof typeof MPESA_ERROR_DEFINITIONS;

export const MPESA_NETWORK = "M-PESA";

function standardError<C extends PaymentErrorCode>(code: C) {
	return renderPaymentErrorDefinition(code, MPESA_NETWORK, wording);
}

export const FALLBACK_ERROR = "unknownError";
export const paymentErrors = defineProviderError(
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
