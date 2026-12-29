import type { PaymentErrorSource, ProviderErrors } from "@senly/errors";

import { apiErrorFactories } from "./errors/api";
import { wording } from "./errors/messages";
import {
	FALLBACK_ERROR,
	MPESA_ERROR_DEFINITIONS,
	MPESA_NETWORK,
	type MpesaErrorCode,
	paymentErrors,
} from "./errors/payment-codes";

export { API_ERROR_CODES as DARAJA_API_ERROR_CODES } from "./errors/api";
export {
	apiErrorFactories as darajaApiErrors,
	MPESA_ERROR_DEFINITIONS,
	MPESA_NETWORK,
	type MpesaErrorCode,
};

export const {
	collect: DARAJA_COLLECT_ERROR_CODES,
	refund: DARAJA_REVERSAL_ERROR_CODES,
	payout: DARAJA_B2C_ERROR_CODES,
	balance: DARAJA_ACCOUNT_BALANCE_ERROR_CODES,
} = paymentErrors.codes;

export const MPESA_PROVIDER_ERRORS = {
	providerId: paymentErrors.providerId,
	codes: paymentErrors.codes,
	apiGuidance: Object.freeze({
		...paymentErrors.apiGuidance,
		...apiErrorFactories.apiGuidance,
	}),
	fallback: paymentErrors[FALLBACK_ERROR]().code,
	definitions: MPESA_ERROR_DEFINITIONS,
	wording,
} as const satisfies ProviderErrors<MpesaErrorCode>;

export const darajaErrors = Object.freeze({
	...paymentErrors,
	...MPESA_PROVIDER_ERRORS,
});

export const MPESA_ERROR_SOURCE = {
	networkName: MPESA_NETWORK,
	errors: MPESA_PROVIDER_ERRORS,
} satisfies PaymentErrorSource;
