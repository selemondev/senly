import type { PaymentErrorDefinition, ProviderErrors } from "@senly/errors";
import { ERROR_TYPE } from "@senly/errors/types";

import { defineProviderError } from "../errors";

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
				"Check GET /refunds/:id and the original Paystack transaction. Do not issue another refund automatically.",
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
} as const satisfies Record<string, PaymentErrorDefinition>;

export const paymentErrors = defineProviderError("paystack", {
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

export const PAYSTACK_PROVIDER_ERRORS = {
	providerId: paymentErrors.providerId,
	codes: paymentErrors.codes,
	fallback: "unknown_error",
	definitions,
	apiGuidance: paymentErrors.apiGuidance,
} as const satisfies ProviderErrors<keyof typeof definitions>;
