import { ERROR_TYPE } from "../types";

export const GENERIC_CUSTOMER_PAYMENT_MESSAGE =
	"The payment did not go through. Try again.";

export const GENERIC_CUSTOMER_REFUND_MESSAGE =
	"The refund did not go through. Contact the seller.";

export const GENERIC_CUSTOMER_PAYOUT_MESSAGE =
	"The payout did not go through. Contact the seller.";

export const NEW_PAYMENT_INSTRUCTION =
	"Do not confirm this payment intent again; create a new payment intent with POST /payment_intents when the buyer asks to pay again.";

export const SHARED_ERROR_REGISTRY = {
	duplicate_transaction: {
		code: "duplicate_transaction",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 409,
		message: "M-PESA rejected the request as a copy of one it already has.",
		action:
			"Check the payment intent for the earlier result before sending a new request.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not resend; check GET /payment_intents/:id for the result of the earlier request.",
		},
		customerMessage:
			"This payment request was already sent. Check the phone for the earlier prompt.",
		url: "https://senly.dev/docs/errors/duplicate-transaction",
	},
	invalid_phone_number: {
		code: "invalid_phone_number",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message: "M-PESA rejected the phone number.",
		action:
			"Show the customer message and collect a Safaricom number in the format 2547XXXXXXXX or 2541XXXXXXXX.",
		agent: {
			retry: "new_payment",
			needs_customer: true,
			instruction:
				"Do not resend this phone number; create a new payment intent with POST /payment_intents once the buyer gives a Safaricom number in the format 2547XXXXXXXX or 2541XXXXXXXX.",
		},
		customerMessage:
			"This phone number cannot receive M-PESA payments. Check the number, then try again.",
		url: "https://senly.dev/docs/errors/invalid-phone-number",
	},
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
	payment_initiation_failed: {
		code: "payment_initiation_failed",
		type: ERROR_TYPE.API,
		statusCode: 503,
		message: "Senly could not send the payment request to M-PESA.",
		action:
			"Check the server logs for this payment intent, then confirm the payment again.",
		agent: {
			retry: "same_request",
			needs_customer: false,
			instruction:
				"Confirm the same payment intent again with POST /payment_intents/:id/confirm.",
		},
		customerMessage: "The payment could not be started. Try again.",
		url: "https://senly.dev/docs/errors/payment-initiation-failed",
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
} as const;
