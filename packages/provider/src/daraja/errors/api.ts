import { defineErrorCodes } from "@senly/errors";
import type { ErrorGuidance } from "@senly/errors/types";

import { defineProviderError, type ProviderError } from "../../index";
import { PROVIDER_ID } from "../protocol/settings";

export const API_ERROR_CODES = defineErrorCodes({
	DARAJA_CREDENTIALS_REJECTED: "Daraja rejected the consumer key or secret.",
	DARAJA_C2B_VERIFICATION_UNAVAILABLE:
		"The payment receipt could not be verified.",
	DARAJA_INVALID_RESPONSE: "Daraja sent an unreadable response.",
	DARAJA_CALLBACK_TOKEN_INVALID: "Invalid or missing callback token",
	C2B_CONFIRMATION_INVOICE_MISSING:
		"Matched C2B confirmation is missing an invoice id.",
});

export const apiErrors = {
	credentialsRejected: {
		...API_ERROR_CODES.DARAJA_CREDENTIALS_REJECTED,
		action:
			"Check DARAJA_CONSUMER_KEY and DARAJA_CONSUMER_SECRET for the selected Daraja environment.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Check the Daraja credentials before running the network check again.",
		},
	},
	verificationUnavailable: {
		...API_ERROR_CODES.DARAJA_C2B_VERIFICATION_UNAVAILABLE,
		action:
			"If your Paybill account has Pull Transactions access, set DARAJA_C2B_ENABLED=true and DARAJA_C2B_VERIFICATION=pull. Restart the server and keep queue workers running.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Check Pull Transactions access and enable Paybill verification before reconciling unverified receipts.",
		},
	},
	invalidResponse: {
		...API_ERROR_CODES.DARAJA_INVALID_RESPONSE,
		statusCode: 502,
		action:
			"Check GET /payment_intents/:id for the outcome before charging again; Daraja's reply could not be read.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Check GET /payment_intents/:id until it reaches a final state; never charge again while PROCESSING.",
		},
	},
	invalidCallbackToken: {
		...API_ERROR_CODES.DARAJA_CALLBACK_TOKEN_INVALID,
		statusCode: 403,
		action:
			"Check that Daraja calls the CallBackURL Senly sent with the STK push, token included.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry; report the request_id to the app's engineers.",
		},
	},
	missingConfirmationInvoice: {
		...API_ERROR_CODES.C2B_CONFIRMATION_INVOICE_MISSING,
		statusCode: 400,
		action:
			"Find the request_id in the server log and report the paybill confirmation it names to the Senly maintainers.",
		agent: {
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry; report the request_id to the app's engineers.",
		},
	},
	tokenFetchFailure: {
		// The original code includes brackets, outside the uppercase API code format.
		code: "[TOKEN_FETCH_FAILURE]",
		message: "Daraja did not issue an access token.",
		statusCode: 500,
		action:
			"Check DARAJA_CONSUMER_KEY, DARAJA_CONSUMER_SECRET and the server's connection to Daraja; no payment prompt was sent.",
		agent: {
			retry: "after_wait",
			wait_seconds: 30,
			needs_customer: false,
			instruction:
				"Wait 30 seconds, then send the same request again with the same Idempotency-Key.",
		},
	},
} as const satisfies Record<string, ProviderError & ErrorGuidance>;

export const apiErrorFactories = defineProviderError(PROVIDER_ID, apiErrors);
