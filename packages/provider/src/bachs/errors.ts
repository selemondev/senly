import {
	defineErrorCodes,
	type PaymentErrorDefinition,
	type PaymentErrorSource,
	type ProviderErrors,
} from "@senly/errors";
import { ERROR_TYPE } from "@senly/errors/types";

import { defineProviderError } from "../errors";

export const apiErrors = defineErrorCodes({
	BACHS_INVALID_SIGNATURE:
		"Bachs webhook verification failed. Check the signing secret, timestamp and raw request body.",
	BACHS_INVALID_WEBHOOK:
		"The Bachs notification lacks a valid event or transaction ID.",
	BACHS_WEBHOOK_MISMATCH:
		"The Bachs notification belongs to another account or payment mode.",
	BACHS_ACCESS_DENIED:
		"Bachs denied access. Check the API key, mode and permissions.",
	BACHS_ACCOUNT_MISMATCH:
		"The Bachs API key belongs to another account. Check BACHS_ACCOUNT_ID.",
	BACHS_CHARGES_DISABLED:
		"Check the account status and enable the selected payment methods in Bachs.",
	BACHS_ACCOUNT_UNAVAILABLE:
		"Bachs did not confirm the account. Retry the account check.",
	BACHS_QUERY_UNAVAILABLE:
		"Bachs did not confirm the result. Retry the lookup with the original reference.",
	BACHS_RECORD_NOT_FOUND:
		"Bachs has no record for this ID. Check the account and payment mode.",
	BACHS_INCOMPLETE_EVIDENCE:
		"The Bachs record is incomplete. Verify the original transaction before settlement.",
	BACHS_CONFLICTING_EVIDENCE:
		"The Bachs records disagree. Check the original transaction before settlement.",
	BACHS_REFUND_NOT_SENT:
		"Bachs did not confirm the original payment. No refund request was sent.",
});

const definitions = {
	bachs_access_denied: {
		code: "bachs_access_denied",
		type: ERROR_TYPE.AUTHENTICATION,
		statusCode: 401,
		message: apiErrors.BACHS_ACCESS_DENIED.message,
		action: "Check BACHS_API_KEY and grant access to the requested operation.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Stop until the operator confirms the Bachs account, mode and API key permissions.",
		},
		customerMessage: "Contact the seller for help with this request.",
		url: "https://docs.bachs.io/authentication",
	},
	bachs_invalid_checkout: {
		code: "bachs_invalid_checkout",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message: "Bachs cannot start checkout with these details.",
		action:
			"Check the price against the account limit, then check the currency, reference, email and return URLs.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Correct the rejected checkout fields before starting another payment.",
		},
		customerMessage: "Contact the seller to finish this payment.",
		url: "https://docs.bachs.io/api-reference/payments/create-checkout-session",
	},
	bachs_method_unavailable: {
		code: "bachs_method_unavailable",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message:
			"Bachs cannot offer the selected payment method for this currency.",
		action:
			"Check the enabled payment methods and currencies in the Bachs account.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Check the merchant account and offer only enabled methods in the original currency.",
		},
		customerMessage: "Choose another payment method.",
		url: "https://docs.bachs.io/guides/payments/payment-method-support",
	},
	bachs_checkout_closed: {
		code: "bachs_checkout_closed",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message: "The Bachs checkout closed without payment.",
		action: "Offer the buyer a new checkout.",
		agent: {
			retry: "new_attempt",
			needs_customer: true,
			instruction:
				"Start another checkout only when the buyer chooses to pay again.",
		},
		customerMessage:
			"This checkout has ended. Start a new payment to continue.",
		url: "https://docs.bachs.io/api-reference/checkout-sessions/object",
	},
	bachs_refund_unavailable: {
		code: "bachs_refund_unavailable",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message: "Bachs cannot refund this payment as requested.",
		action:
			"Check the original charge, refund eligibility, settlement currency and remaining amount.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Check the charge and earlier refunds. Do not convert the amount or send a replacement payment.",
		},
		customerMessage: "Contact the seller to check this refund.",
		url: "https://docs.bachs.io/guides/refunds",
	},
	bachs_insufficient_balance: {
		code: "bachs_insufficient_balance",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 400,
		message: "The available Bachs balance cannot cover this refund.",
		action: "Check the available balance in the original settlement currency.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Wait for funds in the original currency before requesting the refund again.",
		},
		customerMessage: "Contact the seller to check this refund.",
		url: "https://docs.bachs.io/guides/refunds#which-balance-pays",
	},
	bachs_refund_failed: {
		code: "bachs_refund_failed",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message: "Bachs reported a failed refund.",
		action: "Check the refund ID and original charge in Bachs.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Confirm that no funds moved before approving another refund.",
		},
		customerMessage: "The refund failed. Contact the seller for help.",
		url: "https://docs.bachs.io/guides/webhooks/events/refund-failed",
	},
	bachs_outcome_unknown: {
		code: "bachs_outcome_unknown",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 503,
		message: "Bachs did not confirm whether it accepted the request.",
		action:
			"Look up the original checkout or refund before submitting another request.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Wait for the signed event or check the original transaction. Do not resubmit the request.",
		},
		customerMessage: "The result is pending. Wait for confirmation.",
		url: "https://docs.bachs.io/guides/idempotency",
	},
} as const satisfies Record<string, PaymentErrorDefinition>;

const access = ["UNAUTHORIZED", "FORBIDDEN"] as const;
const validation = [
	"BAD_REQUEST",
	"VALIDATION_ERROR",
	"VALIDATION_FAILED",
	"invalid_request",
] as const;

const factories = defineProviderError("bachs", {
	accessDenied: {
		...definitions.bachs_access_denied,
		match: { collect: access, refund: access },
	},
	invalidCheckout: {
		...definitions.bachs_invalid_checkout,
		match: { collect: [...validation, "DEPOSIT_LIMIT_EXCEEDED"] },
	},
	methodUnavailable: {
		...definitions.bachs_method_unavailable,
		match: {
			collect: [
				"PAYMENTS_NOT_ENABLED",
				"PAYMENT_METHOD_NOT_ENABLED",
				"PAYMENT_METHOD_NOT_ALLOWED",
				"CHECKOUT_HAS_NO_PAYMENT_METHOD",
				"CHECKOUT_RESTRICTION_LEAVES_NO_PAYMENT_METHOD",
				"ACCOUNT_NOT_ACTIVATED",
				"ACCOUNT_PAYMENT_METHODS_RESTRICTED",
				"BILLING_CURRENCY_NOT_AVAILABLE",
				"BILLING_CURRENCY_HAS_NO_PAYMENT_METHOD",
				"BASE_CURRENCY_NOT_COLLECTIBLE",
				"BASE_CURRENCY_NOT_ENABLED",
				"BASE_CURRENCY_NOT_CONVERTIBLE",
			],
		},
	},
	checkoutClosed: {
		...definitions.bachs_checkout_closed,
		match: { collect: ["expired", "cancelled"] },
	},
	refundUnavailable: {
		...definitions.bachs_refund_unavailable,
		match: {
			refund: [
				...validation,
				"CHARGE_DISPUTED",
				"REFUND_AMOUNT_NOT_KNOWN_YET",
				"ACCOUNT_CANNOT_MOVE_MONEY",
				"NOT_FOUND",
			],
		},
	},
	insufficientBalance: {
		...definitions.bachs_insufficient_balance,
		match: { refund: ["INSUFFICIENT_BALANCE"] },
	},
	refundFailed: {
		...definitions.bachs_refund_failed,
		match: { refund: ["failed", "REFUND_FAILED"] },
	},
});

const catalog = {
	providerId: "bachs",
	codes: factories.codes,
	apiGuidance: factories.apiGuidance,
	definitions,
	fallback: "unknown_error",
} as const satisfies ProviderErrors<keyof typeof definitions>;

export const bachsErrors = Object.freeze({ ...factories, ...catalog });

export const source = {
	networkName: "Bachs",
	errors: catalog,
} satisfies PaymentErrorSource;
