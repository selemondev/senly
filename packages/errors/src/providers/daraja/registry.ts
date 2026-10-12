import { SHARED_ERROR_REGISTRY } from "../../shared";
import { ERROR_TYPE } from "../../types";

export const DARAJA_ERROR_REGISTRY = {
	...SHARED_ERROR_REGISTRY,

	insufficient_funds: {
		code: "insufficient_funds",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message: "Insufficient funds.",
		description:
			"The customer's M-PESA account does not have enough balance to complete this transaction.",
		url: "/errors/insufficient-funds",
	},

	transaction_cancelled: {
		code: "transaction_cancelled",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message: "Transaction cancelled.",
		description: "The customer cancelled the payment request.",
		url: "/errors/transaction-cancelled",
	},

	transaction_timeout: {
		code: "transaction_timeout",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 408,
		message: "Transaction timed out.",
		description:
			"The customer did not enter their M-PESA PIN within the allowed time.",
		url: "/errors/transaction-timeout",
	},

	invalid_pin: {
		code: "invalid_pin",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message: "Wrong M-PESA PIN.",
		description: "The customer entered the wrong M-PESA PIN.",
		url: "/errors/invalid-pin",
	},

	transaction_in_progress: {
		code: "transaction_in_progress",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 409,
		message: "Transaction in progress.",
		description:
			"A payment request for this transaction is currently being processed.",
		url: "/errors/transaction-in-progress",
	},

	transaction_expired: {
		code: "transaction_expired",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 408,
		message: "Transaction expired.",
		description: "The transaction request exceeded its validity period.",
		url: "/errors/transaction-expired",
	},

	daily_limit_exceeded: {
		code: "daily_limit_exceeded",
		type: ERROR_TYPE.PAYMENT,
		statusCode: 402,
		message: "Daily limit exceeded.",
		description:
			"The customer has reached their daily M-PESA transaction limit.",
		url: "/errors/daily-limit-exceeded",
	},

	invalid_amount: {
		code: "invalid_amount",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message: "Invalid amount.",
		description:
			"The amount is outside the allowed range for M-PESA transactions.",
		url: "/errors/invalid-amount",
	},

	missing_parameter: {
		code: "missing_parameter",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message: "Missing required parameter.",
		description: "One or more required fields are missing from the request.",
		url: "/errors/missing-parameter",
	},

	invalid_access_token: {
		code: "invalid_access_token",
		type: ERROR_TYPE.AUTHENTICATION,
		statusCode: 401,
		message: "Invalid access token.",
		description: "The access token is invalid, malformed, or expired.",
		url: "/errors/invalid-access-token",
	},

	invalid_credentials: {
		code: "invalid_credentials",
		type: ERROR_TYPE.AUTHENTICATION,
		statusCode: 401,
		message: "Invalid credentials.",
		description: "The consumer key or secret is incorrect.",
		url: "/errors/invalid-credentials",
	},

	rate_limit_exceeded: {
		code: "rate_limit_exceeded",
		type: ERROR_TYPE.RATE_LIMIT,
		statusCode: 429,
		message: "Rate limit exceeded.",
		description: "Too many requests have been made in a short period.",
		url: "/errors/rate-limit-exceeded",
	},

	provider_unavailable: {
		code: "provider_unavailable",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 503,
		message: "Provider unavailable.",
		description: "M-PESA is temporarily unavailable.",
		url: "/errors/provider-unavailable",
	},

	provider_timeout: {
		code: "provider_timeout",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 504,
		message: "Provider timeout.",
		description: "M-PESA did not respond within the expected time.",
		url: "/errors/provider-timeout",
	},

	internal_server_error: {
		code: "internal_server_error",
		type: ERROR_TYPE.API,
		statusCode: 500,
		message: "Internal server error.",
		description: "An unexpected error occurred on M-PESA's servers.",
		url: "/errors/internal-server-error",
	},

	urls_already_registered: {
		code: "urls_already_registered",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 409,
		message: "URLs already registered.",
		description: "Callback URLs are already registered for this shortcode.",
		url: "/errors/urls-already-registered",
	},

	unknown_error: {
		code: "unknown_error",
		type: ERROR_TYPE.API,
		statusCode: 500,
		message: "Unknown error.",
		description: "An unrecognized error occurred.",
		url: "/errors/unknown-error",
	},
} as const;

export type CanonicalDarajaErrorCode = keyof typeof DARAJA_ERROR_REGISTRY;
