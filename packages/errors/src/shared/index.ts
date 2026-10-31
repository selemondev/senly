import { ERROR_TYPE } from "../types";

export const GENERIC_CUSTOMER_PAYMENT_MESSAGE =
	"The payment did not go through. Try again.";

export const GENERIC_CUSTOMER_REFUND_MESSAGE =
	"The refund did not go through. Contact the seller.";

export const SHARED_ERROR_REGISTRY = {
	duplicate_transaction: {
		code: "duplicate_transaction",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 409,
		message: "M-PESA rejected the request as a copy of one it already has.",
		action:
			"Check the payment intent for the earlier result before sending a new request.",
		customerMessage:
			"This payment request was already sent. Check the phone for the earlier prompt.",
		url: "/errors/duplicate-transaction",
	},
	invalid_phone_number: {
		code: "invalid_phone_number",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message: "M-PESA rejected the phone number.",
		action:
			"Ask the customer for a Safaricom number in the format 2547XXXXXXXX or 2541XXXXXXXX, then try again.",
		customerMessage:
			"This phone number cannot receive M-PESA payments. Check the number, then try again.",
		url: "/errors/invalid-phone-number",
	},
	invalid_request_payload: {
		code: "invalid_request_payload",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message: "M-PESA rejected a field in the payment request.",
		action:
			"Check the shortcode, amount, account reference and callback URL sent to M-PESA, then try again.",
		customerMessage:
			"The payment could not be started. Contact the seller to finish the payment.",
		url: "/errors/invalid-request-payload",
	},
	resource_not_found: {
		code: "resource_not_found",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 404,
		message: "M-PESA could not find the requested resource.",
		action:
			"Check that the Daraja environment, sandbox or production, matches the credentials in use.",
		customerMessage:
			"The payment could not be started. Contact the seller to finish the payment.",
		url: "/errors/resource-not-found",
	},
	payment_initiation_failed: {
		code: "payment_initiation_failed",
		type: ERROR_TYPE.API,
		statusCode: 503,
		message: "Senly could not send the payment request to M-PESA.",
		action:
			"Check the server logs for this payment intent, then confirm the payment again.",
		customerMessage: "The payment could not be started. Try again.",
		url: "/errors/payment-initiation-failed",
	},
	test_clocks_disabled: {
		code: "test_clocks_disabled",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 404,
		message:
			"Test clocks are turned off, and this payment belongs to a test clock customer.",
		action:
			"Set testClocks: true in createSenly and run the app with NODE_ENV=development, then try again.",
		customerMessage: "The payment could not be started. Try again.",
		url: "/errors/test-clocks-disabled",
	},
} as const;
