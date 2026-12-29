import {
	defineErrorCodes,
	type PaymentErrorCode,
	type PaymentErrorDefinition,
	type PaymentErrorSource,
	type ProviderErrors,
} from "@senly/errors";
import { ERROR_TYPE } from "@senly/errors/types";

export const apiErrors = defineErrorCodes({
	FLUTTERWAVE_INVALID_SIGNATURE:
		"Flutterwave webhook verification failed. Match FLUTTERWAVE_WEBHOOK_SECRET to the secret hash in the dashboard.",
	FLUTTERWAVE_INVALID_WEBHOOK:
		"The Flutterwave notification lacks a valid event or record ID.",
	FLUTTERWAVE_WEBHOOK_MISMATCH:
		"The Flutterwave notification does not match the expected account or transaction.",
	FLUTTERWAVE_ACCESS_DENIED:
		"Flutterwave denied access. Check API permissions, the secret key and payment mode.",
	FLUTTERWAVE_HEALTH_UNAVAILABLE:
		"Flutterwave did not answer the connection check. Retry the check.",
	FLUTTERWAVE_REFUND_NOT_SENT:
		"Senly did not send a refund request. Verify the original payment in Flutterwave.",
	FLUTTERWAVE_INCOMPLETE_EVIDENCE:
		"Flutterwave returned an incomplete record. Look up the original payment or refund before settlement.",
	FLUTTERWAVE_CONFLICTING_EVIDENCE:
		"The Flutterwave records disagree. Match FLUTTERWAVE_ACCOUNT_ID to the verified transaction’s account_id, then check the reference, amount and currency.",
	FLUTTERWAVE_QUERY_UNAVAILABLE:
		"Flutterwave did not confirm the result. Retry the lookup with the original reference.",
	FLUTTERWAVE_RECORD_NOT_FOUND:
		"Flutterwave found no matching record. Check the reference, account and payment mode.",
});

const checkoutGuide =
	"https://developer.flutterwave.com/docs/collections-inflow/flutterwave-standard";
const refundGuide =
	"https://developer.flutterwave.com/docs/payment-operations/refunds";

const definitions = {
	flutterwave_invalid_email: {
		code: "flutterwave_invalid_email",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message: "Flutterwave requires a valid email address for checkout.",
		action: "Ask the buyer for a valid email address.",
		agent: {
			retry: "new_request",
			needs_customer: true,
			instruction:
				"Wait for the buyer to supply a valid email address before starting checkout.",
		},
		customerMessage: "Enter a valid email address to continue.",
		url: checkoutGuide,
	},
	flutterwave_invalid_request: {
		code: "flutterwave_invalid_request",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message: "Flutterwave cannot start checkout with these payment details.",
		action: "Check the transaction reference, amount, currency and return URL.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Correct the checkout details and confirm the reference is unique before sending another request.",
		},
		customerMessage: "Contact the seller to finish this payment.",
		url: checkoutGuide,
	},
	flutterwave_refund_unavailable: {
		code: "flutterwave_refund_unavailable",
		type: ERROR_TYPE.INVALID_REQUEST,
		statusCode: 400,
		message: "Flutterwave cannot refund this payment as requested.",
		action:
			"Check the original payment, prior refunds and available balance. For a partial refund, check the dashboard setting.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Confirm the remaining refundable amount in the original currency before requesting a refund.",
		},
		customerMessage: "Contact the seller to review this refund.",
		url: refundGuide,
	},
	flutterwave_refund_failed: {
		code: "flutterwave_refund_failed",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 502,
		message: "Flutterwave reported that the refund failed.",
		action:
			"Look up the refund by ID and compare its flw_ref with the original payment.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Confirm that no funds moved. Do not issue a replacement refund automatically.",
		},
		customerMessage: "The refund failed. Contact the seller for help.",
		url: refundGuide,
	},
	flutterwave_outcome_unknown: {
		code: "flutterwave_outcome_unknown",
		type: ERROR_TYPE.PROVIDER,
		statusCode: 503,
		message: "Flutterwave did not confirm whether it accepted the request.",
		action: "Look up the original payment or refund in Flutterwave.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Wait for confirmation. Do not send another payment or refund.",
		},
		customerMessage:
			"The result is pending. Wait for confirmation before trying again.",
		url: "https://developer.flutterwave.com/docs/transaction-verification",
	},
} as const satisfies Record<string, PaymentErrorDefinition>;

type FlutterwaveCode = keyof typeof definitions | PaymentErrorCode;

export const flutterwaveErrors = {
	providerId: "flutterwave",
	definitions,
	fallback: "unknown_error",
	codes: {
		collect: new Map<string, FlutterwaveCode>([
			["invalid_email", "flutterwave_invalid_email"],
			["invalid_request", "flutterwave_invalid_request"],
			["credentials", "invalid_credentials"],
			["cancelled", "transaction_cancelled"],
			["expired", "transaction_expired"],
		]),
		refund: new Map<string, FlutterwaveCode>([
			["credentials", "invalid_credentials"],
			["invalid_request", "flutterwave_refund_unavailable"],
			["refund_unavailable", "flutterwave_refund_unavailable"],
			["failed", "flutterwave_refund_failed"],
			["below_minimum", "invalid_amount"],
		]),
		payout: new Map<string, never>(),
		balance: new Map<string, never>(),
	},
	wording: {
		invalid_credentials: {
			action:
				"Check FLUTTERWAVE_SECRET_KEY against the account and payment mode.",
			agentInstruction:
				"Stop until the merchant confirms the Flutterwave secret key and payment mode.",
			customerMessage: "Contact the seller for help with this request.",
		},
		transaction_cancelled: {
			message: "The buyer cancelled Flutterwave checkout.",
			customerMessage: "Checkout was cancelled. Start checkout again to pay.",
		},
		transaction_expired: {
			message: "Flutterwave checkout expired before payment.",
			customerMessage: "This payment link expired. Start checkout again.",
		},
		invalid_amount: {
			message:
				"The refund falls below the Flutterwave minimum for this currency.",
			action:
				"Review the minimum refund amount in the original payment currency.",
			agentInstruction:
				"Ask the merchant to review the refund. Do not raise the amount or change the currency.",
			customerMessage: "Contact the seller to review the refund amount.",
		},
	},
} as const satisfies ProviderErrors<FlutterwaveCode>;

export const source = {
	networkName: "Flutterwave",
	errors: flutterwaveErrors,
} satisfies PaymentErrorSource;
