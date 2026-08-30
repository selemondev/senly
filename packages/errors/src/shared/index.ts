import { ERROR_TYPE } from "../types";

export const SHARED_ERROR_REGISTRY = {
	duplicate_transaction: {
		code: "duplicate_transaction",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 409,
		message: "Transaction already exists.",
		description:
			"A transaction with the same parameters has already been submitted.",
		url: "/errors/duplicate-transaction",
	},
	invalid_phone_number: {
		code: "invalid_phone_number",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message: "The phone number provided is invalid.",
		description:
			"The phone number must be in a valid format (e.g. 2547XXXXXXXX).",
		url: "/errors/invalid-phone-number",
	},
	invalid_request_payload: {
		code: "invalid_request_payload",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message: "The request payload is invalid.",
		description: "The request body is malformed or contains unexpected fields.",
		url: "/errors/invalid-request-payload",
	},
	resource_not_found: {
		code: "resource_not_found",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 404,
		message: "Requested resource not found.",
		description: "The requested resource does not exist or has been deleted.",
		url: "/errors/resource-not-found",
	},
} as const;
