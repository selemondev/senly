import {
	GENERIC_CUSTOMER_PAYMENT_MESSAGE,
	GENERIC_CUSTOMER_PAYOUT_MESSAGE,
	GENERIC_CUSTOMER_REFUND_MESSAGE,
	NEW_PAYMENT_INSTRUCTION,
	SHARED_ERROR_REGISTRY,
} from "../../shared";
import { ERROR_TYPE } from "../../types";

const FIX_DARAJA_KEYS_INSTRUCTION =
	"Do not retry; correct DARAJA_CONSUMER_KEY and DARAJA_CONSUMER_SECRET for this environment, then confirm the payment intent again with POST /payment_intents/:id/confirm.";

const WAIT_FOR_FINAL_STATE_INSTRUCTION =
	"Check GET /payment_intents/:id until it reaches a final state; never charge again while PROCESSING.";

export const DARAJA_ERROR_REGISTRY = {
	...SHARED_ERROR_REGISTRY,

	insufficient_funds: {
		code: "insufficient_funds",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message: "The customer's M-PESA balance was too low for this payment.",
		action:
			"Show the customer message and offer a new payment once the buyer has topped up M-PESA.",
		agent: {
			retry: "new_payment",
			needs_customer: true,
			instruction: NEW_PAYMENT_INSTRUCTION,
		},
		customerMessage:
			"The M-PESA balance is too low for this payment. Top up M-PESA, then try again.",
		url: "https://senly.dev/docs/errors/insufficient-funds",
	},

	transaction_cancelled: {
		code: "transaction_cancelled",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message: "The customer cancelled the M-PESA prompt on the phone.",
		action: "Show the customer message and let the buyer start a new payment.",
		agent: {
			retry: "new_payment",
			needs_customer: true,
			instruction: NEW_PAYMENT_INSTRUCTION,
		},
		customerMessage:
			"The payment was cancelled on the phone. Start the payment again to pay.",
		url: "https://senly.dev/docs/errors/transaction-cancelled",
	},

	customer_unreachable: {
		code: "customer_unreachable",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 408,
		message:
			"M-PESA could not reach the phone, or the customer did not enter a PIN in time.",
		action:
			"Show the customer message on the checkout screen and offer a new payment.",
		agent: {
			retry: "new_payment",
			needs_customer: true,
			instruction: NEW_PAYMENT_INSTRUCTION,
		},
		customerMessage:
			"The phone did not respond to the payment request. Check that it is on and has network, then try again.",
		url: "https://senly.dev/docs/errors/customer-unreachable",
	},

	invalid_pin: {
		code: "invalid_pin",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message: "The customer entered the wrong M-PESA PIN.",
		action: "Show the customer message and offer a new payment.",
		agent: {
			retry: "new_payment",
			needs_customer: true,
			instruction: NEW_PAYMENT_INSTRUCTION,
		},
		customerMessage:
			"The M-PESA PIN was wrong. Try again with the correct PIN.",
		url: "https://senly.dev/docs/errors/invalid-pin",
	},

	transaction_in_progress: {
		code: "transaction_in_progress",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 409,
		message: "M-PESA is still handling another payment request on this phone.",
		action:
			"Wait 60 seconds for the open request on the phone to finish or expire, then offer a new payment.",
		agent: {
			retry: "after_wait",
			wait_seconds: 60,
			needs_customer: false,
			instruction:
				"Wait 60 seconds for the open M-PESA request to expire, then create a new payment intent with POST /payment_intents.",
		},
		customerMessage:
			"Another M-PESA request is open on this phone. Finish or cancel it, then try again.",
		url: "https://senly.dev/docs/errors/transaction-in-progress",
	},

	transaction_expired: {
		code: "transaction_expired",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 408,
		message: "The M-PESA prompt expired before the customer approved it.",
		action: "Show the customer message and offer a new payment.",
		agent: {
			retry: "new_payment",
			needs_customer: true,
			instruction: NEW_PAYMENT_INSTRUCTION,
		},
		customerMessage:
			"The payment request expired before it was approved. Try again and approve the prompt when it appears.",
		url: "https://senly.dev/docs/errors/transaction-expired",
	},

	daily_limit_exceeded: {
		code: "daily_limit_exceeded",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message: "The payment would take the customer over the daily M-PESA limit.",
		action:
			"Show the customer message and offer a smaller payment, or a new payment the next day.",
		agent: {
			retry: "new_payment",
			needs_customer: true,
			instruction:
				"Do not confirm this payment intent again; create a new payment intent with POST /payment_intents for a smaller amount, or on the next day.",
		},
		customerMessage:
			"This payment is over the daily M-PESA limit. Pay a smaller amount or try again tomorrow.",
		url: "https://senly.dev/docs/errors/daily-limit-exceeded",
	},

	merchant_balance_limit_exceeded: {
		code: "merchant_balance_limit_exceeded",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message:
			"The payment would take the Pay Bill or Till Number over its M-PESA balance limit.",
		action:
			"Ask Safaricom to raise the balance limit of the Pay Bill or Till Number, or settle funds out of it, then create a new payment.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry until the Pay Bill or Till Number is under its balance limit; then create a new payment intent with POST /payment_intents.",
		},
		customerMessage:
			"The payment could not be completed. Contact the seller to finish the payment.",
		url: "https://senly.dev/docs/errors/merchant-balance-limit-exceeded",
	},

	customer_pin_locked: {
		code: "customer_pin_locked",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message: "The customer's M-PESA security credential is locked.",
		action:
			"Show the customer message and offer a new payment once the customer has had the M-PESA PIN unlocked.",
		agent: {
			retry: "new_payment",
			needs_customer: true,
			instruction: NEW_PAYMENT_INSTRUCTION,
		},
		customerMessage:
			"The M-PESA PIN is locked. Call Safaricom Customer Care on 100 or 200 to unlock it, then try again.",
		url: "https://senly.dev/docs/errors/customer-pin-locked",
	},

	invalid_amount: {
		code: "invalid_amount",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message: "The amount is outside the range M-PESA accepts for one payment.",
		action:
			"Check the amount against the M-PESA limits for this till or paybill, then create a new payment.",
		agent: {
			retry: "new_payment",
			needs_customer: false,
			instruction:
				"Do not retry this amount; create a new payment intent with POST /payment_intents for an amount M-PESA accepts.",
		},
		customerMessage:
			"M-PESA does not accept this amount. Contact the seller to finish the payment.",
		url: "https://senly.dev/docs/errors/invalid-amount",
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

	invalid_access_token: {
		code: "invalid_access_token",
		type: ERROR_TYPE.AUTHENTICATION,
		statusCode: 401,
		message: "M-PESA rejected the access token.",
		action:
			"Check the Daraja consumer key and secret for this environment, then try again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction: FIX_DARAJA_KEYS_INSTRUCTION,
		},
		customerMessage:
			"The payment could not be started. Contact the seller to finish the payment.",
		url: "https://senly.dev/docs/errors/invalid-access-token",
	},

	invalid_credentials: {
		code: "invalid_credentials",
		type: ERROR_TYPE.AUTHENTICATION,
		statusCode: 401,
		message: "M-PESA rejected the Daraja credentials.",
		action:
			"Check the consumer key, consumer secret, shortcode and passkey for this environment.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction: FIX_DARAJA_KEYS_INSTRUCTION,
		},
		customerMessage:
			"The payment could not be started. Contact the seller to finish the payment.",
		url: "https://senly.dev/docs/errors/invalid-credentials",
	},

	rate_limit_exceeded: {
		code: "rate_limit_exceeded",
		type: ERROR_TYPE.RATE_LIMIT,
		statusCode: 429,
		message:
			"M-PESA turned the request away for too many requests in a short time.",
		action:
			"Wait 60 seconds before sending more requests; check the payment status before charging again.",
		agent: {
			retry: "after_wait",
			wait_seconds: 60,
			needs_customer: false,
			instruction:
				"Wait 60 seconds, then check GET /payment_intents/:id before sending any new payment request.",
		},
		customerMessage: "M-PESA is busy right now. Try again in a minute.",
		url: "https://senly.dev/docs/errors/rate-limit-exceeded",
	},

	provider_unavailable: {
		code: "provider_unavailable",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 503,
		message: "M-PESA is not accepting requests right now.",
		action:
			"Wait 2 minutes, then check the payment status before charging again.",
		agent: {
			retry: "after_wait",
			wait_seconds: 120,
			needs_customer: false,
			instruction:
				"Wait 120 seconds, then check GET /payment_intents/:id before creating a new payment intent.",
		},
		customerMessage:
			"M-PESA is not available right now. Try again in a few minutes.",
		url: "https://senly.dev/docs/errors/provider-unavailable",
	},

	provider_timeout: {
		code: "provider_timeout",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 504,
		message: "M-PESA did not answer the request in time.",
		action:
			"Check the payment status before charging again; create a new payment only if the payment failed.",
		agent: {
			retry: "after_wait",
			wait_seconds: 60,
			needs_customer: false,
			instruction:
				"Wait 60 seconds, then check GET /payment_intents/:id; create a new payment intent only if it reached FAILED.",
		},
		customerMessage:
			"M-PESA took too long to respond. Try again in a few minutes.",
		url: "https://senly.dev/docs/errors/provider-timeout",
	},

	internal_server_error: {
		code: "internal_server_error",
		type: ERROR_TYPE.API,
		statusCode: 500,
		message: "M-PESA had an internal error with this request.",
		action:
			"Wait 2 minutes, then check the payment status before charging again.",
		agent: {
			retry: "after_wait",
			wait_seconds: 120,
			needs_customer: false,
			instruction:
				"Wait 120 seconds, then check GET /payment_intents/:id before creating a new payment intent.",
		},
		customerMessage:
			"M-PESA is not available right now. Try again in a few minutes.",
		url: "https://senly.dev/docs/errors/internal-server-error",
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

	send_state_unreadable: {
		code: "send_state_unreadable",
		type: ERROR_TYPE.API,
		statusCode: 409,
		message:
			"Senly cannot tell if M-PESA already received this payment or refund. The send state on the record is unreadable. Senly sent nothing.",
		action:
			"Find the payment or refund in the M-PESA business portal. Then repair provider_metadata on the record before Senly sends again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not create another payment or refund for this record. Report its id to an operator. The operator finds it in the M-PESA business portal.",
		},
		customerMessage:
			"The payment could not be started. Contact the seller to finish the payment.",
		url: "https://senly.dev/docs/errors/send-state-unreadable",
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

	reversal_insufficient_balance: {
		code: "reversal_insufficient_balance",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message:
			"The M-PESA business account balance was too low to reverse this payment.",
		action:
			"Top up the M-PESA business account, then refund the payment again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry until the M-PESA business account is topped up; then retry the refund with POST /refunds/:id/process.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/reversal-insufficient-balance",
	},

	initiator_rejected: {
		code: "initiator_rejected",
		type: ERROR_TYPE.AUTHENTICATION,
		statusCode: 401,
		message: "M-PESA rejected the initiator name or security credential.",
		action:
			"Check the Daraja initiator name and security credential for this environment, then refund the payment again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry; correct DARAJA_INITIATOR_NAME and DARAJA_SECURITY_CREDENTIAL, then retry the refund with POST /refunds/:id/process.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/initiator-rejected",
	},

	security_credential_locked: {
		code: "security_credential_locked",
		type: ERROR_TYPE.AUTHENTICATION,
		statusCode: 401,
		message: "M-PESA has locked the initiator's security credential.",
		action:
			"Have Safaricom unlock the initiator, then refund the payment again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry until Safaricom unlocks the initiator; then retry the refund with POST /refunds/:id/process.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/security-credential-locked",
	},

	reversal_not_accepted: {
		code: "reversal_not_accepted",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message: "M-PESA did not accept the reversal request.",
		action:
			"Look up provider_code in the Daraja result codes, then refund the payment again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry until the cause named by provider_code is fixed; then retry the refund with POST /refunds/:id/process.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/reversal-not-accepted",
	},

	reversal_outcome_unknown: {
		code: "reversal_outcome_unknown",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message: "M-PESA did not confirm whether it received the reversal request.",
		action:
			"Check the M-PESA portal for the reversal before refunding the payment again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Check GET /refunds/:id until it reaches a final state; never create another refund for this payment while it is PROCESSING.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/reversal-outcome-unknown",
	},

	reversal_no_response: {
		code: "reversal_no_response",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message:
			"The simulated reversal got no response, and its test clock was deleted.",
		action:
			"Create the refund again on a clock with a success outcome queued to test a reversal that settles.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry; this refund belonged to a deleted test clock.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/reversal-no-response",
	},

	reversal_unconfirmed: {
		code: "reversal_unconfirmed",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message:
			"Senly sent the reversal request, but M-PESA returned no reference and no result within 24 hours.",
		action:
			"Find the reversal of the payment's M-PESA receipt in the M-PESA business portal before refunding the payment again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not create another refund for this payment; report the refund id to an operator, who checks the M-PESA business portal.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/reversal-unconfirmed",
	},

	reversal_result_unapplied: {
		code: "reversal_result_unapplied",
		type: ERROR_TYPE.API,
		statusCode: 500,
		message:
			"M-PESA reported the reversal result, but Senly failed to apply it to the refund on every attempt.",
		action:
			"Read the payment worker log for the refund id and fix the failure; the next refund status sweep requests the result again and settles the refund.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not create another refund for this payment; check GET /refunds/:id until it reaches a final state, and report the refund id to an operator if it stays PROCESSING.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/reversal-result-unapplied",
	},

	reversal_claimed_by_another_refund: {
		code: "reversal_claimed_by_another_refund",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message:
			"M-PESA reported the payment reversed, but another refund on the payment sent its own reversal request or already settled.",
		action:
			"Match the payment's reversal in the M-PESA business portal to one refund; when the reversal belongs to the other refund, cancel this one with POST /refunds/:id/cancel.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not create another refund for this payment; report the refund id to an operator, who matches the reversal in the M-PESA business portal.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/reversal-claimed-by-another-refund",
	},

	reversal_settled_by_another_refund: {
		code: "reversal_settled_by_another_refund",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message:
			"M-PESA settled the payment's reversal for another refund on the payment, and this refund's reversal request moved no money.",
		action:
			"Retry the refund with POST /refunds/:id/process when the customer is still owed its amount, or cancel it with POST /refunds/:id/cancel.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry automatically; report the refund id to an operator, who decides whether the customer is still owed its amount.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/reversal-settled-by-another-refund",
	},

	reversal_late_success: {
		code: "reversal_late_success",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message:
			"M-PESA reported this refund's reversal succeeded after the refund was canceled or sent to M-PESA again.",
		action:
			"Find the reversal in the M-PESA business portal and record the refunded amount; the ledger has no entry for it.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not create another refund for this payment; report the refund id to an operator, who checks the M-PESA business portal.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/reversal-late-success",
	},

	reversal_amount_mismatch: {
		code: "reversal_amount_mismatch",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message:
			"M-PESA reported a reversal amount that differs from the amount Senly requested.",
		action:
			"Compare the reversal in the M-PESA business portal with the refund amount and record the difference; the ledger has no entry for this reversal.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not create another refund for this payment; report the refund id to an operator, who checks the M-PESA business portal.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/reversal-amount-mismatch",
	},

	reversal_missing_transaction: {
		code: "reversal_missing_transaction",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message: "The original payment has no M-PESA transaction to reverse.",
		action:
			"Check that the payment succeeded through M-PESA before refunding it.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry; refund only payment intents that reached SUCCEEDED through M-PESA.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/reversal-missing-transaction",
	},

	refund_exceeds_refundable: {
		code: "refund_exceeds_refundable",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message:
			"The refund is larger than the amount left to refund on the original payment.",
		action:
			"Refund at most the amount left on the payment, then create the refund again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry this refund; create a new refund with POST /refunds for at most the amount left on the payment.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/refund-exceeds-refundable",
	},

	reversal_receipt_not_found: {
		code: "reversal_receipt_not_found",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 404,
		message:
			"Senly did not find the M-PESA receipt for this payment within 48 hours.",
		action: "Reverse the payment by hand in the M-PESA business portal.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry; the payment can only be reversed in the M-PESA business portal.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/reversal-receipt-not-found",
	},

	refund_initiation_failed: {
		code: "refund_initiation_failed",
		type: ERROR_TYPE.API,
		statusCode: 503,
		message: "Senly could not send the reversal request to M-PESA.",
		action:
			"Check the server logs for this refund, then refund the payment again.",
		agent: {
			retry: "same_request",
			needs_customer: false,
			instruction: "Retry the same refund with POST /refunds/:id/process.",
		},
		customerMessage: GENERIC_CUSTOMER_REFUND_MESSAGE,
		url: "https://senly.dev/docs/errors/refund-initiation-failed",
	},

	payment_method_inactive: {
		code: "payment_method_inactive",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message:
			"The payment provider is inactive on this server, so Senly sent nothing to it.",
		action:
			"Set the provider variables that inspectProviders() reports as missing or invalid, restart the server, then retry the operation.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry until the merchant fixes the provider settings and restarts the server.",
		},
		customerMessage:
			"This payment method is not available for this merchant right now. Another method can be chosen.",
		url: "https://senly.dev/docs/errors/payment-method-inactive",
	},

	payout_insufficient_balance: {
		code: "payout_insufficient_balance",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message:
			"The M-PESA business account balance was too low to send this payout.",
		action:
			"Top up the M-PESA business account that sends payouts, then send the payout again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry until the M-PESA business account is topped up; then send the payout again.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYOUT_MESSAGE,
		url: "https://senly.dev/docs/errors/payout-insufficient-balance",
	},

	payout_initiator_rejected: {
		code: "payout_initiator_rejected",
		type: ERROR_TYPE.AUTHENTICATION,
		statusCode: 401,
		message:
			"M-PESA rejected the initiator name or security credential for the payout.",
		action:
			"Check the Daraja B2C initiator name and security credential for this environment, then send the payout again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry; correct DARAJA_B2C_INITIATOR_NAME and DARAJA_B2C_SECURITY_CREDENTIAL, then send the payout again.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYOUT_MESSAGE,
		url: "https://senly.dev/docs/errors/payout-initiator-rejected",
	},

	payout_credential_locked: {
		code: "payout_credential_locked",
		type: ERROR_TYPE.AUTHENTICATION,
		statusCode: 401,
		message:
			"M-PESA has locked the security credential of the payout initiator.",
		action: "Have Safaricom unlock the initiator, then send the payout again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry until Safaricom unlocks the initiator; then send the payout again.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYOUT_MESSAGE,
		url: "https://senly.dev/docs/errors/payout-credential-locked",
	},

	payout_not_accepted: {
		code: "payout_not_accepted",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message: "M-PESA did not accept the payout request.",
		action:
			"Look up provider_code in the Daraja B2C result codes, fix the cause, then send the payout again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry until the cause named by provider_code is fixed; then send the payout again.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYOUT_MESSAGE,
		url: "https://senly.dev/docs/errors/payout-not-accepted",
	},

	payout_amount_rejected: {
		code: "payout_amount_rejected",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message:
			"The payout amount is outside the range M-PESA accepts for one transfer.",
		action:
			"Send the payout again with an amount inside the limits of the M-PESA business account.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry this amount; send a new payout for an amount M-PESA accepts.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYOUT_MESSAGE,
		url: "https://senly.dev/docs/errors/payout-amount-rejected",
	},

	payout_limit_exceeded: {
		code: "payout_limit_exceeded",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message:
			"The payout would pass a daily or balance limit of the M-PESA business account or the recipient.",
		action:
			"Send a smaller payout, or send it again once the limit no longer applies.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry this amount today; send a smaller payout, or send it again on the next day.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYOUT_MESSAGE,
		url: "https://senly.dev/docs/errors/payout-limit-exceeded",
	},

	payout_recipient_rejected: {
		code: "payout_recipient_rejected",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message: "M-PESA rejected the phone number that should receive the payout.",
		action:
			"Check that the recipient phone number belongs to a registered M-PESA customer, then send the payout again.",
		agent: {
			retry: "none",
			needs_customer: true,
			instruction:
				"Do not retry this phone number; collect an M-PESA number from the customer, then send a new payout.",
		},
		customerMessage:
			"The payout could not be sent to this phone number. Check the number, then contact the seller.",
		url: "https://senly.dev/docs/errors/payout-recipient-rejected",
	},

	payout_initiation_failed: {
		code: "payout_initiation_failed",
		type: ERROR_TYPE.API,
		statusCode: 503,
		message: "Senly could not send the payout request to M-PESA.",
		action:
			"Check the server logs for this payout, then create a new payout for the recipient.",
		agent: {
			retry: "new_payment",
			needs_customer: false,
			instruction:
				"Create a new payout with a new Idempotency-Key after checking that GET /payouts/:id is FAILED.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYOUT_MESSAGE,
		url: "https://senly.dev/docs/errors/payout-initiation-failed",
	},

	payout_outcome_unknown: {
		code: "payout_outcome_unknown",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message: "M-PESA did not confirm whether it received the payout request.",
		action:
			"Wait for the Transaction Status check that Senly runs on the payout; check the M-PESA portal before paying the recipient again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Check GET /payouts/:id until it reaches a final state; never create another payout for the same recipient and amount while it is PROCESSING.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYOUT_MESSAGE,
		url: "https://senly.dev/docs/errors/payout-outcome-unknown",
	},

	payout_result_unapplied: {
		code: "payout_result_unapplied",
		type: ERROR_TYPE.API,
		statusCode: 500,
		message:
			"M-PESA reported the payout result, but Senly did not apply it to the payout.",
		action:
			"Read the payment worker log for the payout id and fix the failure; the next payout status sweep requests the result again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not create another payout for the same recipient and amount; check GET /payouts/:id until it reaches a final state, and report the payout id to an operator if it stays PROCESSING.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYOUT_MESSAGE,
		url: "https://senly.dev/docs/errors/payout-result-unapplied",
	},

	payout_late_success: {
		code: "payout_late_success",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message: "M-PESA reported this payout paid after the payout was canceled.",
		action:
			"Find the payment in the M-PESA business portal; the ledger records the money that left the B2C account.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not create another payout for the same recipient and amount; report the payout id to an operator, who checks the M-PESA business portal.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYOUT_MESSAGE,
		url: "https://senly.dev/docs/errors/payout-late-success",
	},

	payout_amount_mismatch: {
		code: "payout_amount_mismatch",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message:
			"M-PESA reported a paid amount that differs from the amount of the payout.",
		action:
			"Compare the payment in the M-PESA business portal with the payout amount and record the difference; the payout stays PROCESSING.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not create another payout for the same recipient and amount; report the payout id to an operator, who checks the M-PESA business portal.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYOUT_MESSAGE,
		url: "https://senly.dev/docs/errors/payout-amount-mismatch",
	},

	payout_no_response: {
		code: "payout_no_response",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message:
			"The simulated payout got no response, and its test clock was deleted.",
		action:
			"Create the payout again on a clock with a success outcome queued to test a payout that settles.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry; this payout belonged to a deleted test clock.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYOUT_MESSAGE,
		url: "https://senly.dev/docs/errors/payout-no-response",
	},

	account_balance_initiator_rejected: {
		code: "account_balance_initiator_rejected",
		type: ERROR_TYPE.AUTHENTICATION,
		statusCode: 401,
		message:
			"M-PESA rejected the initiator name or security credential for the account balance query.",
		action:
			"Check the Daraja initiator name and security credential for this environment, then query the balance again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry; correct the Daraja initiator name and security credential, then query the balance again.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYMENT_MESSAGE,
		url: "https://senly.dev/docs/errors/account-balance-initiator-rejected",
	},

	account_balance_credential_locked: {
		code: "account_balance_credential_locked",
		type: ERROR_TYPE.AUTHENTICATION,
		statusCode: 401,
		message:
			"M-PESA has locked the security credential of the initiator that queries the account balance.",
		action:
			"Have Safaricom unlock the initiator, then query the balance again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry until Safaricom unlocks the initiator; then query the balance again.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYMENT_MESSAGE,
		url: "https://senly.dev/docs/errors/account-balance-credential-locked",
	},

	account_balance_not_accepted: {
		code: "account_balance_not_accepted",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message: "M-PESA did not accept the account balance query.",
		action:
			"Look up provider_code in the Daraja Account Balance result codes, fix the cause, then query the balance again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry until the cause named by provider_code is fixed; then query the balance again.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYMENT_MESSAGE,
		url: "https://senly.dev/docs/errors/account-balance-not-accepted",
	},

	unknown_error: {
		code: "unknown_error",
		type: ERROR_TYPE.API,
		statusCode: 500,
		message: "M-PESA returned a result code Senly does not recognise.",
		action:
			"Look up provider_code in the Daraja result codes, then check the payment in the M-PESA portal before trying again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry; check GET /payment_intents/:id and the M-PESA portal before charging again.",
		},
		customerMessage: GENERIC_CUSTOMER_PAYMENT_MESSAGE,
		url: "https://senly.dev/docs/errors/unknown-error",
	},
} as const;

export type CanonicalDarajaErrorCode = keyof typeof DARAJA_ERROR_REGISTRY;

// SAFETY: Object.keys of this const object literal returns exactly its own keys, and the registry is never empty.
export const DARAJA_ERROR_CODES = Object.keys(DARAJA_ERROR_REGISTRY) as [
	CanonicalDarajaErrorCode,
	...CanonicalDarajaErrorCode[],
];
