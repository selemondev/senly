import {
	type PaymentErrorCode,
	type PaymentErrorSource,
	type ProviderErrors,
	renderPaymentErrorDefinition,
} from "@senly/errors";

import { defineProviderError } from "../index";
import { apiErrors } from "./errors/api";
import { wording } from "./errors/messages";
import {
	MPESA_ERROR_DEFINITIONS,
	type MpesaErrorCode,
} from "./errors/payment-codes";

export { DARAJA_API_ERROR_CODES } from "./errors/api";
export { MPESA_ERROR_DEFINITIONS, type MpesaErrorCode };
export const MPESA_NETWORK = "M-PESA";

function standard<C extends PaymentErrorCode>(code: C) {
	return renderPaymentErrorDefinition(code, MPESA_NETWORK, wording);
}

export const darajaApiErrors = defineProviderError("daraja", apiErrors);

const fallback = "unknownError";
export const darajaErrors = defineProviderError(
	"daraja",
	{
		invalidAccessToken: {
			...standard("invalid_access_token"),
			match: { collect: ["400.003.01", "404.001.03"] },
		},
		invalidCredentials: {
			...standard("invalid_credentials"),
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
		invalidPin: { ...standard("invalid_pin"), match: { collect: ["2001"] } },
		invalidPhoneNumber: {
			...standard("invalid_phone_number"),
			match: { collect: ["400.002.02"] },
		},
		rateLimitExceeded: {
			...standard("rate_limit_exceeded"),
			match: { collect: ["500.003.03", "100000011", "100000002", "429"] },
		},
		insufficientFunds: {
			...standard("insufficient_funds"),
			match: { collect: ["1"] },
		},
		invalidAmount: {
			...standard("invalid_amount"),
			match: { collect: ["2", "3"], refund: ["2"] },
		},
		dailyLimitExceeded: {
			...standard("daily_limit_exceeded"),
			match: { collect: ["4"] },
		},
		transactionCancelled: {
			...standard("transaction_cancelled"),
			match: { collect: ["1032"] },
		},
		customerUnreachable: {
			...standard("customer_unreachable"),
			match: { collect: ["1037"] },
		},
		transactionInProgress: {
			...standard("transaction_in_progress"),
			match: { collect: ["1001", "500.001.1001"] },
		},
		transactionExpired: {
			...standard("transaction_expired"),
			match: { collect: ["1019"] },
		},
		internalServerError: {
			...standard("internal_server_error"),
			match: { collect: ["500.003.1001", "17", "100000004", "405.001", "500"] },
		},
		urlsAlreadyRegistered: {
			...MPESA_ERROR_DEFINITIONS.urls_already_registered,
			match: { collect: ["urls_already_registered"] },
		},
		providerUnavailable: {
			...standard("provider_unavailable"),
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
			...standard("provider_timeout"),
			match: { collect: ["1055", "504"] },
		},
		duplicateTransaction: {
			...standard("duplicate_transaction"),
			match: { collect: ["15", "500.002.1001"], payout: ["500.002.1001"] },
		},
		merchantBalanceLimitExceeded: {
			...standard("merchant_balance_limit_exceeded"),
			match: { collect: ["8"] },
		},
		customerPinLocked: {
			...standard("customer_pin_locked"),
			match: { collect: ["8006"] },
		},
		resourceNotFound: {
			...MPESA_ERROR_DEFINITIONS.resource_not_found,
			match: { collect: ["404.001.01", "404.003.01"] },
		},
		reversalInsufficientBalance: {
			...standard("reversal_insufficient_balance"),
			match: { refund: ["1"] },
		},
		initiatorRejected: {
			...standard("initiator_rejected"),
			match: { refund: ["2001", "21", "2028"] },
		},
		securityCredentialLocked: {
			...standard("security_credential_locked"),
			match: { refund: ["8006"] },
		},
		reversalNotAccepted: {
			...standard("reversal_not_accepted"),
			match: { refund: ["11", "2006"] },
		},
		refundExceedsRefundable: {
			...standard("refund_exceeds_refundable"),
			match: { refund: ["R000001"] },
		},
		reversalMissingTransaction: {
			...standard("reversal_missing_transaction"),
			match: { refund: ["R000002"] },
		},
		payoutInsufficientBalance: {
			...standard("payout_insufficient_balance"),
			match: { payout: ["1"] },
		},
		payoutAmountRejected: {
			...standard("payout_amount_rejected"),
			match: { payout: ["2", "3"] },
		},
		payoutLimitExceeded: {
			...standard("payout_limit_exceeded"),
			match: { payout: ["4", "8"] },
		},
		payoutNotAccepted: {
			...standard("payout_not_accepted"),
			match: { payout: ["11", "2006", "2028"] },
		},
		payoutInitiatorRejected: {
			...standard("payout_initiator_rejected"),
			match: { payout: ["21", "2001", "SFC_IC0003"] },
		},
		payoutRecipientRejected: {
			...standard("payout_recipient_rejected"),
			match: { payout: ["2040"] },
		},
		payoutCredentialLocked: {
			...standard("payout_credential_locked"),
			match: { payout: ["8006"] },
		},
		accountBalanceNotAccepted: {
			...standard("account_balance_not_accepted"),
			match: { balance: ["11", "2006", "2028"] },
		},
		accountBalanceInitiatorRejected: {
			...standard("account_balance_initiator_rejected"),
			match: { balance: ["21", "2001", "SFC_IC0003"] },
		},
		accountBalanceCredentialLocked: {
			...standard("account_balance_credential_locked"),
			match: { balance: ["8006"] },
		},
		testClocksDisabled: standard("test_clocks_disabled"),
		providerOutcomeUnknown: MPESA_ERROR_DEFINITIONS.provider_outcome_unknown,
		sendStateUnreadable: standard("send_state_unreadable"),
		paymentStatusUnknown: MPESA_ERROR_DEFINITIONS.payment_status_unknown,
		unknownError: standard("unknown_error"),
	},
	{ fallback },
);

export const {
	collect: DARAJA_COLLECT_ERROR_CODES,
	refund: DARAJA_REVERSAL_ERROR_CODES,
	payout: DARAJA_B2C_ERROR_CODES,
	balance: DARAJA_ACCOUNT_BALANCE_ERROR_CODES,
} = darajaErrors.codes;

export const MPESA_PROVIDER_ERRORS = {
	providerId: darajaErrors.providerId,
	codes: darajaErrors.codes,
	apiGuidance: Object.freeze({
		...darajaErrors.apiGuidance,
		...darajaApiErrors.apiGuidance,
	}),
	fallback: darajaErrors[fallback]().code,
	definitions: MPESA_ERROR_DEFINITIONS,
	wording,
} as const satisfies ProviderErrors<MpesaErrorCode>;

export const MPESA_ERROR_SOURCE: PaymentErrorSource = {
	networkName: MPESA_NETWORK,
	errors: MPESA_PROVIDER_ERRORS,
};
