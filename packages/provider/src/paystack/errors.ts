import {
	defineErrorCodes,
	type PaymentErrorDefinition,
	type PaymentErrorSource,
	type ProviderErrors,
} from "@senly/errors";
import { ERROR_TYPE } from "@senly/errors/types";

import { defineProviderError } from "../errors";

export const apiErrors = defineErrorCodes({
	PAYSTACK_INVALID_SIGNATURE:
		"The Paystack webhook signature is invalid. Check the signing secret, timestamp and raw request body.",
	PAYSTACK_WEBHOOK_MISMATCH:
		"Paystack sent a notification for another account, mode or payment. Check the webhook endpoint.",
	PAYSTACK_INVALID_WEBHOOK:
		"Paystack sent an incomplete notification. Check the transaction or refund in Paystack.",
	PAYSTACK_ACCESS_DENIED:
		"Paystack denied access. Check the secret key, payment mode and IP allowlist.",
	PAYSTACK_HEALTH_UNAVAILABLE:
		"Paystack did not return the payment session timeout. Retry the integration check.",
	PAYSTACK_QUERY_UNAVAILABLE:
		"Paystack did not confirm the result. Retry the lookup with the original reference.",
	PAYSTACK_RECORD_NOT_FOUND:
		"Paystack has no record for this reference. Check the account and payment mode.",
	PAYSTACK_INCOMPLETE_EVIDENCE:
		"Paystack returned an incomplete record. Verify the original transaction before settlement.",
	PAYSTACK_CONFLICTING_EVIDENCE:
		"The Paystack records disagree. Compare the account, reference and receipt before settlement.",
	PAYSTACK_REVERSED:
		"Paystack reversed this payment. Check the refund or dispute before settlement.",
	PAYSTACK_REFUND_NEEDS_ATTENTION:
		"Paystack needs the buyer’s bank details. Complete the existing refund in Paystack.",
});

const definitions = {
	paystack_invalid_email: {
		code: "paystack_invalid_email",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message: "Paystack requires a valid email address.",
		action: "Collect a valid email address before starting checkout.",
		agent: {
			retry: "new_request",
			needs_customer: true,
			instruction:
				"Wait for a valid email address, then submit the corrected checkout details.",
		},
		customerMessage: "Enter a valid email address.",
		url: "https://paystack.com/docs/api/transaction/",
	},
	paystack_invalid_credentials: {
		code: "paystack_invalid_credentials",
		type: ERROR_TYPE.AUTHENTICATION,
		statusCode: 401,
		message: "Paystack rejected the credentials.",
		action: "Check PAYSTACK_SECRET_KEY for the current payment mode.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Stop the request until the operator verifies the secret key and payment mode.",
		},
		customerMessage: "Contact the seller for help with this request.",
		url: "https://paystack.com/docs/api/authentication/",
	},
	paystack_refund_failed: {
		code: "paystack_refund_failed",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message: "Paystack reported that the refund failed.",
		action: "Check the refund in Paystack before requesting another refund.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Check GET /refund/:id and the original Paystack transaction. Do not send another refund automatically.",
		},
		customerMessage: "The refund failed. Contact the seller for help.",
		url: "https://paystack.com/docs/api/refund/",
	},
	paystack_invalid_refund: {
		code: "paystack_invalid_refund",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message: "Paystack cannot accept this refund request.",
		action:
			"Check the original transaction, refund reference, currency and amount.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Verify the original payment and its remaining refundable amount before submitting a corrected refund.",
		},
		customerMessage: "Contact the seller to check this refund.",
		url: "https://paystack.com/docs/api/refund/",
	},
	paystack_payment_failed: {
		code: "paystack_payment_failed",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message: "Paystack reported that the payment failed.",
		action: "Offer a new payment attempt.",
		agent: {
			retry: "new_attempt",
			needs_customer: true,
			instruction:
				"Start a new attempt only when the buyer chooses to pay again.",
		},
		customerMessage: "The payment failed. Try another payment option.",
		url: "https://paystack.com/docs/payments/verify-payments/",
	},
	paystack_invalid_request: {
		code: "paystack_invalid_request",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message: "Paystack cannot accept this payment request.",
		action: "Check the payment details before starting checkout.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Check the transaction reference, amount and currency before submitting a corrected request.",
		},
		customerMessage: "Contact the seller to finish the payment.",
		url: "https://paystack.com/docs/api/transaction/",
	},
	paystack_outcome_unknown: {
		code: "paystack_outcome_unknown",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 503,
		message: "Paystack did not confirm whether it accepted the request.",
		action: "Look up the payment or refund by its original reference.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Wait for verification. Do not create another payment or refund.",
		},
		customerMessage: "The result is pending. Please wait before trying again.",
		url: "https://paystack.com/docs/payments/verify-payments/",
	},
} as const satisfies Record<string, PaymentErrorDefinition>;

const factories = defineProviderError("paystack", {
	invalidEmail: {
		...definitions.paystack_invalid_email,
		match: { collect: ["invalid_email"] },
	},
	invalidCredentials: {
		...definitions.paystack_invalid_credentials,
		match: { collect: [401, 403], refund: [401, 403] },
	},
	refundFailed: {
		...definitions.paystack_refund_failed,
		match: { refund: ["failed"] },
	},
	invalidRefund: {
		...definitions.paystack_invalid_refund,
		match: { refund: ["invalid_request"] },
	},
	failed: {
		...definitions.paystack_payment_failed,
		match: { collect: ["failed"] },
	},
	invalidRequest: {
		...definitions.paystack_invalid_request,
		match: { collect: ["invalid_request"] },
	},
});

const catalog = {
	providerId: "paystack",
	codes: factories.codes,
	fallback: "unknown_error",
	definitions,
	apiGuidance: factories.apiGuidance,
} as const satisfies ProviderErrors<keyof typeof definitions>;

export const source = {
	networkName: "Paystack",
	errors: catalog,
} satisfies PaymentErrorSource;

export const paystackErrors = Object.freeze({ ...factories, ...catalog });
