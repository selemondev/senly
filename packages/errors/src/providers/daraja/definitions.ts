import type { PaymentErrorDefinition } from "../../payment-error-definitions";
import type { ServedPaymentErrorCode } from "../../served-payment-error-codes";
import { ERROR_TYPE } from "../../types";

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
	test_clocks_disabled: {
		code: "test_clocks_disabled",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 404,
		message:
			"Test clocks are turned off, and this payment belongs to a test clock customer.",
		action:
			"Set testClocks: true in createSenly and run the app with NODE_ENV=development, then try again.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry; set testClocks: true in createSenly and NODE_ENV=development, then start the payment again.",
		},
		customerMessage: "The payment could not be started. Try again.",
		url: "https://senly.dev/docs/errors/test-clocks-disabled",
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
} as const satisfies {
	readonly [K in ServedPaymentErrorCode]?: PaymentErrorDefinition<K>;
};

export type MpesaErrorCode = keyof typeof MPESA_ERROR_DEFINITIONS;
