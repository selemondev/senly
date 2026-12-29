import {
	defineErrorCodes,
	type PaymentErrorDefinition,
	type PaymentErrorSource,
	type ProviderErrors,
} from "@senly/errors";
import { ERROR_TYPE } from "@senly/errors/types";

export const apiErrors = defineErrorCodes({
	STRIPE_SDK_MISSING:
		"Install stripe 23.4 or a compatible 23.x release to use the Stripe adapter.",
	STRIPE_REQUEST_BLOCKED: "The Stripe request is not allowed at this step.",
	STRIPE_INVALID_RESPONSE: "Stripe returned an unexpected HTTP status.",
	STRIPE_INCOMPLETE_EVIDENCE:
		"Stripe did not return enough information to verify this payment or refund.",
	STRIPE_CONFLICTING_EVIDENCE:
		"The Stripe records disagree. Check the payment or refund before settling.",
	STRIPE_ACCOUNT_MISMATCH: "The Stripe key belongs to another account.",
	STRIPE_CHARGES_DISABLED: "Stripe disabled card payments on this account.",
	STRIPE_CREDENTIALS_REJECTED:
		"Stripe rejected the account lookup. Check the server key and its permissions.",
	STRIPE_ACCOUNT_UNAVAILABLE:
		"Stripe did not answer the account check. Settlement is on hold.",
	STRIPE_QUERY_UNAVAILABLE:
		"Stripe did not confirm the result. Retry the lookup before sending another request.",
	STRIPE_INVALID_SIGNATURE:
		"Stripe webhook signature verification failed. Check the endpoint secret and the original request bytes.",
	STRIPE_REFERENCE_MISMATCH:
		"The Checkout Session reference differs from the signed payment metadata.",
	STRIPE_CHECKOUT_NOT_SENT:
		"Stripe Checkout did not start. No request was sent.",
	STRIPE_ORIGINAL_PAYMENT_UNAVAILABLE:
		"Stripe could not verify the original payment. No refund request was sent.",
});

const definitions = {
	stripe_card_declined: {
		code: "stripe_card_declined",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message: "Stripe declined the card payment.",
		action: "Offer another card or payment method.",
		agent: {
			retry: "new_attempt",
			needs_customer: true,
			instruction:
				"Wait for the buyer to choose another payment method before starting a new attempt.",
		},
		customerMessage: "Your card was declined. Try another card.",
		url: "https://docs.stripe.com/declines/codes",
	},
	stripe_checkout_expired: {
		code: "stripe_checkout_expired",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 410,
		message: "The Stripe Checkout Session expired without a payment.",
		action: "Offer a new checkout for the unpaid order.",
		agent: {
			retry: "new_attempt",
			needs_customer: true,
			instruction:
				"Wait for the buyer to restart checkout. Do not reuse the expired link.",
		},
		customerMessage: "This checkout link expired. Start a new checkout.",
		url: "https://docs.stripe.com/api/checkout/sessions/expire",
	},
	stripe_charges_disabled: {
		code: "stripe_charges_disabled",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 503,
		message: "Stripe has disabled card payments for this account.",
		action:
			"Check the account requirements and the card payments capability in Stripe.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Wait for Stripe to enable charges and recheck the account before starting a payment.",
		},
		customerMessage:
			"Card payments are unavailable. Choose another payment method.",
		url: "https://docs.stripe.com/connect/account-capabilities",
	},
	stripe_credentials_rejected: {
		code: "stripe_credentials_rejected",
		type: ERROR_TYPE.AUTHENTICATION,
		statusCode: 401,
		message: "Stripe rejected the server key or its permissions.",
		action:
			"Check STRIPE_SECRET_KEY, the account, the payment mode and the key permissions.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Stop automated retries. Have an operator verify the key against the configured Stripe account.",
		},
		customerMessage: "Contact the seller for help with this request.",
		url: "https://docs.stripe.com/keys",
	},
	stripe_invalid_request: {
		code: "stripe_invalid_request",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message: "The request does not meet Stripe's payment requirements.",
		action:
			"Check the amount in minor units, currency, payer email and payment reference.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Check the request in the Stripe Dashboard using the request ID before correcting it.",
		},
		customerMessage: "Contact the seller to finish this payment.",
		url: "https://docs.stripe.com/error-codes",
	},
	stripe_refund_unavailable: {
		code: "stripe_refund_unavailable",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 409,
		message: "The original payment does not support this refund.",
		action:
			"Check the original Stripe payment, its currency, any disputes and the remaining refundable amount.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Check the original payment and all prior refunds before requesting another refund.",
		},
		customerMessage: "Contact the seller to check this refund.",
		url: "https://docs.stripe.com/api/refunds/create",
	},
	stripe_refund_failed: {
		code: "stripe_refund_failed",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message: "Stripe reported that the refund failed or was canceled.",
		action:
			"Review the refund in Stripe and check the remaining balance on the original payment.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Read GET /refunds/:id. Do not create a replacement refund without approval.",
		},
		customerMessage:
			"The refund did not go through. Contact the seller for help.",
		url: "https://docs.stripe.com/refunds#failed-refunds",
	},
	stripe_outcome_unknown: {
		code: "stripe_outcome_unknown",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message: "Stripe did not confirm whether it accepted the request.",
		action:
			"Check the original operation in Stripe and wait for verification before submitting another request.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Check the existing payment or refund. Do not send a second charge or refund.",
		},
		customerMessage:
			"We are checking the result. Please wait before trying again.",
		url: "https://docs.stripe.com/api/idempotent_requests",
	},
} as const satisfies Record<string, PaymentErrorDefinition>;

type StripeCode = keyof typeof definitions;

export const stripeErrors = {
	providerId: "stripe",
	definitions,
	fallback: "unknown_error",
	codes: {
		collect: new Map<string, StripeCode>([
			["card_declined", "stripe_card_declined"],
			["expired", "stripe_checkout_expired"],
			["charges_disabled", "stripe_charges_disabled"],
			["credentials", "stripe_credentials_rejected"],
			["invalid_request", "stripe_invalid_request"],
		]),
		refund: new Map<string, StripeCode>([
			["failed", "stripe_refund_failed"],
			["canceled", "stripe_refund_failed"],
			["credentials", "stripe_credentials_rejected"],
			["invalid_request", "stripe_refund_unavailable"],
			["unavailable", "stripe_refund_unavailable"],
		]),
		payout: new Map<string, never>(),
		balance: new Map<string, never>(),
	},
} as const satisfies ProviderErrors<StripeCode>;

export const source = {
	networkName: "Stripe",
	errors: stripeErrors,
} satisfies PaymentErrorSource;
