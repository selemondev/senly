import {
	GENERIC_CUSTOMER_PAYMENT_MESSAGE,
	GENERIC_CUSTOMER_REFUND_MESSAGE,
	SHARED_ERROR_REGISTRY,
} from "../../shared";
import { ERROR_TYPE } from "../../types";

export const DARAJA_ERROR_REGISTRY = {
	...SHARED_ERROR_REGISTRY,

	insufficient_funds: {
		code: "insufficient_funds",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message: "The customer's M-PESA balance was too low for this payment.",
		action:
			"Ask the customer to top up M-PESA or pay a smaller amount, then try again.",
		customerMessage:
			"The M-PESA balance is too low for this payment. Top up M-PESA, then try again.",
		url: "/errors/insufficient-funds",
	},

	transaction_cancelled: {
		code: "transaction_cancelled",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message: "The customer cancelled the M-PESA prompt on the phone.",
		action:
			"Ask the customer whether the cancel was on purpose, then start a new payment if they still want to pay.",
		customerMessage:
			"The payment was cancelled on the phone. Start the payment again to pay.",
		url: "/errors/transaction-cancelled",
	},

	customer_unreachable: {
		code: "customer_unreachable",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 408,
		message:
			"M-PESA could not reach the phone, or the customer did not enter a PIN in time.",
		action:
			"Ask the customer to check that the phone is on and has network, then try again.",
		customerMessage:
			"The phone did not respond to the payment request. Check that it is on and has network, then try again.",
		url: "/errors/customer-unreachable",
	},

	invalid_pin: {
		code: "invalid_pin",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message: "The customer entered the wrong M-PESA PIN.",
		action: "Ask the customer to try again with the correct M-PESA PIN.",
		customerMessage:
			"The M-PESA PIN was wrong. Try again with the correct PIN.",
		url: "/errors/invalid-pin",
	},

	transaction_in_progress: {
		code: "transaction_in_progress",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 409,
		message: "M-PESA is still handling another payment request on this phone.",
		action:
			"Wait for the earlier request to finish or expire, then try again in a minute.",
		customerMessage:
			"Another M-PESA request is open on this phone. Finish or cancel it, then try again.",
		url: "/errors/transaction-in-progress",
	},

	transaction_expired: {
		code: "transaction_expired",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 408,
		message: "The M-PESA prompt expired before the customer approved it.",
		action:
			"Ask the customer to approve the prompt as soon as it appears, then try again.",
		customerMessage:
			"The payment request expired before it was approved. Try again and approve the prompt when it appears.",
		url: "/errors/transaction-expired",
	},

	daily_limit_exceeded: {
		code: "daily_limit_exceeded",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message: "The payment would take the customer over the daily M-PESA limit.",
		action: "Ask the customer to pay a smaller amount or try again tomorrow.",
		customerMessage:
			"This payment is over the daily M-PESA limit. Pay a smaller amount or try again tomorrow.",
		url: "/errors/daily-limit-exceeded",
	},

	invalid_amount: {
		code: "invalid_amount",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message: "The amount is outside the range M-PESA accepts for one payment.",
		action:
			"Check the amount against the M-PESA limits for this till or paybill, then try again.",
		customerMessage:
			"M-PESA does not accept this amount. Contact the seller to finish the payment.",
		url: "/errors/invalid-amount",
	},

	missing_parameter: {
		code: "missing_parameter",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message: "M-PESA rejected the payment request for a missing field.",
		action:
			"Check that the shortcode, passkey and callback URL are set for this environment, then try again.",
		customerMessage:
			"The payment could not be started. Contact the seller to finish the payment.",
		url: "/errors/missing-parameter",
	},

	invalid_access_token: {
		code: "invalid_access_token",
		type: ERROR_TYPE.AUTHENTICATION,
		statusCode: 401,
		message: "M-PESA rejected the access token.",
		action:
			"Check the Daraja consumer key and secret for this environment, then try again.",
		customerMessage:
			"The payment could not be started. Contact the seller to finish the payment.",
		url: "/errors/invalid-access-token",
	},

	invalid_credentials: {
		code: "invalid_credentials",
		type: ERROR_TYPE.AUTHENTICATION,
		statusCode: 401,
		message: "M-PESA rejected the Daraja credentials.",
		action:
			"Check the consumer key, consumer secret, shortcode and passkey for this environment.",
		customerMessage:
			"The payment could not be started. Contact the seller to finish the payment.",
		url: "/errors/invalid-credentials",
	},

	rate_limit_exceeded: {
		code: "rate_limit_exceeded",
		type: ERROR_TYPE.RATE_LIMIT,
		statusCode: 429,
		message:
			"M-PESA turned the request away for too many requests in a short time.",
		action:
			"Wait a minute before sending more requests. Check the payment status before charging the customer again.",
		customerMessage: "M-PESA is busy right now. Try again in a minute.",
		url: "/errors/rate-limit-exceeded",
	},

	provider_unavailable: {
		code: "provider_unavailable",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 503,
		message: "M-PESA is not accepting requests right now.",
		action: "Try again in a few minutes.",
		customerMessage:
			"M-PESA is not available right now. Try again in a few minutes.",
		url: "/errors/provider-unavailable",
	},

	provider_timeout: {
		code: "provider_timeout",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 504,
		message: "M-PESA did not answer the request in time.",
		action:
			"Check the payment status before trying again. Try again only if the payment failed.",
		customerMessage:
			"M-PESA took too long to respond. Try again in a few minutes.",
		url: "/errors/provider-timeout",
	},

	internal_server_error: {
		code: "internal_server_error",
		type: ERROR_TYPE.API,
		statusCode: 500,
		message: "M-PESA had an internal error with this request.",
		action: "Try again in a few minutes.",
		customerMessage:
			"M-PESA is not available right now. Try again in a few minutes.",
		url: "/errors/internal-server-error",
	},

	urls_already_registered: {
		code: "urls_already_registered",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 409,
		message: "Callback URLs are already registered for this shortcode.",
		action:
			"Keep the registered URLs, or ask Safaricom to remove them before registering new ones.",
		customerMessage:
			"The payment could not be started. Contact the seller to finish the payment.",
		url: "/errors/urls-already-registered",
	},

	provider_outcome_unknown: {
		code: "provider_outcome_unknown",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message: "M-PESA did not confirm whether it received the payment request.",
		action:
			"Wait for the status check to settle the payment. Do not send another request until it does.",
		customerMessage:
			"The payment result is not known yet. Check the phone for an M-PESA message before paying again.",
		url: "/errors/provider-outcome-unknown",
	},

	payment_status_unknown: {
		code: "payment_status_unknown",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 504,
		message:
			"M-PESA has not reported a final result for this payment after repeated status checks.",
		action:
			"Check the payment in the M-PESA portal before charging the customer again.",
		customerMessage:
			"The payment result is not known yet. Check the phone for an M-PESA message before paying again.",
		url: "/errors/payment-status-unknown",
	},

	reversal_insufficient_balance: {
		code: "reversal_insufficient_balance",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message:
			"The M-PESA business account balance was too low to reverse this payment.",
		action:
			"Top up the M-PESA business account, then refund the payment again.",
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "/errors/reversal-insufficient-balance",
	},

	initiator_rejected: {
		code: "initiator_rejected",
		type: ERROR_TYPE.AUTHENTICATION,
		statusCode: 401,
		message: "M-PESA rejected the initiator name or security credential.",
		action:
			"Check the Daraja initiator name and security credential for this environment, then refund the payment again.",
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "/errors/initiator-rejected",
	},

	security_credential_locked: {
		code: "security_credential_locked",
		type: ERROR_TYPE.AUTHENTICATION,
		statusCode: 401,
		message: "M-PESA has locked the initiator's security credential.",
		action:
			"Ask Safaricom to unlock the initiator, then refund the payment again.",
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "/errors/security-credential-locked",
	},

	reversal_not_accepted: {
		code: "reversal_not_accepted",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message: "M-PESA did not accept the reversal request.",
		action:
			"Look up provider_code in the Daraja result codes, then refund the payment again.",
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "/errors/reversal-not-accepted",
	},

	reversal_outcome_unknown: {
		code: "reversal_outcome_unknown",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message: "M-PESA did not confirm whether it received the reversal request.",
		action:
			"Check the M-PESA portal for the reversal before refunding the payment again.",
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "/errors/reversal-outcome-unknown",
	},

	reversal_missing_transaction: {
		code: "reversal_missing_transaction",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message: "The original payment has no M-PESA transaction to reverse.",
		action:
			"Check that the payment succeeded through M-PESA before refunding it.",
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "/errors/reversal-missing-transaction",
	},

	refund_exceeds_refundable: {
		code: "refund_exceeds_refundable",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message:
			"The refund is larger than the amount left to refund on the original payment.",
		action:
			"Refund at most the amount left on the payment, then create the refund again.",
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "/errors/refund-exceeds-refundable",
	},

	reversal_receipt_not_found: {
		code: "reversal_receipt_not_found",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 404,
		message:
			"Senly did not find the M-PESA receipt for this payment within 48 hours.",
		action: "Reverse the payment by hand in the M-PESA business portal.",
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "/errors/reversal-receipt-not-found",
	},

	refund_initiation_failed: {
		code: "refund_initiation_failed",
		type: ERROR_TYPE.API,
		statusCode: 503,
		message: "Senly could not send the reversal request to M-PESA.",
		action:
			"Check the server logs for this refund, then refund the payment again.",
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "/errors/refund-initiation-failed",
	},

	unknown_error: {
		code: "unknown_error",
		type: ERROR_TYPE.API,
		statusCode: 500,
		message: "M-PESA returned a result code Senly does not recognise.",
		action:
			"Look up provider_code in the Daraja result codes, then check the payment in the M-PESA portal before trying again.",
		customerMessage: GENERIC_CUSTOMER_PAYMENT_MESSAGE,
		url: "/errors/unknown-error",
	},
} as const;

export type CanonicalDarajaErrorCode = keyof typeof DARAJA_ERROR_REGISTRY;
