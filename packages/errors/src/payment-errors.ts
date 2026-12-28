import { readAgentGuidance } from "@senly/shared";

import { API_ERROR_GUIDANCE } from "./api-error-agent";
import {
	PAYMENT_ERROR_DEFINITIONS,
	type PaymentErrorCode,
	type PaymentErrorDefinition,
	type PaymentErrorSource,
	type ProviderErrorContext,
	type ProviderErrors,
	renderPaymentErrorDefinition,
} from "./payment-error-definitions";
import { SERVED_PAYMENT_ERROR_CODES } from "./served-payment-error-codes";
import { GENERIC_CUSTOMER_PAYMENT_MESSAGE } from "./shared";
import { ENVELOPE_ERROR_TYPE } from "./types";
import type {
	ErrorGuidance,
	PaymentError,
	ProviderErrorCode,
	ServedPaymentErrorCode,
} from "./types";
import { normalizeProviderErrorCode } from "./utils";

const isPaymentErrorCode = (code: string): code is PaymentErrorCode =>
	Object.hasOwn(PAYMENT_ERROR_DEFINITIONS, code);

const SERVED_CODES: ReadonlySet<string> = new Set(SERVED_PAYMENT_ERROR_CODES);

const isServedPaymentErrorCode = (
	code: string,
): code is ServedPaymentErrorCode => SERVED_CODES.has(code);

const definitionFor = (
	code: string,
	source: PaymentErrorSource,
): PaymentErrorDefinition | undefined => {
	if (isPaymentErrorCode(code)) {
		return renderPaymentErrorDefinition(
			code,
			source.networkName,
			source.errors.wording,
		);
	}
	const definitions: Readonly<Record<string, PaymentErrorDefinition>> =
		source.errors.definitions ?? {};
	const definition = Object.hasOwn(definitions, code)
		? definitions[code]
		: undefined;
	if (!definition || definition.code !== code) return undefined;
	const agent = readAgentGuidance(definition.agent);
	return agent && { ...definition, agent };
};

/** The definition a payment error code takes for this source; unknown codes take `unknown_error`. */
export const paymentErrorDefinitionFor = (
	code: string,
	source: PaymentErrorSource,
): PaymentErrorDefinition<ServedPaymentErrorCode> => {
	const definition = definitionFor(code, source);
	return definition !== undefined && isServedPaymentErrorCode(definition.code)
		? { ...definition, code: definition.code }
		: renderPaymentErrorDefinition(
				"unknown_error",
				source.networkName,
				source.errors.wording,
			);
};

const toPaymentError = (
	definition: PaymentErrorDefinition<ServedPaymentErrorCode>,
	at: Date,
	providerCode: ProviderErrorCode | null,
): PaymentError => ({
	type: ENVELOPE_ERROR_TYPE[definition.type],
	code: definition.code,
	message: definition.message,
	action: definition.action,
	agent: definition.agent,
	url: definition.url,
	provider_code:
		providerCode === null ? null : normalizeProviderErrorCode(providerCode),
	timestamp: at.toISOString(),
});

/** The payment error for a Senly payment error code, in the source's wording, stamped with `at`. */
export const paymentErrorFor = (
	code: string,
	at: Date,
	source: PaymentErrorSource,
	providerCode: ProviderErrorCode | null = null,
): PaymentError =>
	toPaymentError(paymentErrorDefinitionFor(code, source), at, providerCode);

/** A provider result code from one operation, mapped to its payment error; `unmapped` is true when the provider's fallback code stood in. */
export type ProviderPaymentError = {
	error: PaymentError;
	definition: PaymentErrorDefinition<ServedPaymentErrorCode>;
	unmapped: boolean;
};

/** The payment error for a raw provider result code from `context`; unmapped codes take the provider's fallback code. */
export const providerPaymentError = (
	context: ProviderErrorContext,
	providerCode: ProviderErrorCode,
	at: Date,
	source: PaymentErrorSource,
): ProviderPaymentError => {
	const mapped = source.errors.codes[context].get(
		normalizeProviderErrorCode(providerCode),
	);
	const definition = paymentErrorDefinitionFor(
		mapped ?? source.errors.fallback,
		source,
	);
	return {
		error: toPaymentError(definition, at, providerCode),
		definition,
		unmapped: mapped === undefined,
	};
};

/** The buyer-facing sentence for a payment error code, or a generic sentence for anything unmapped. */
export const customerPaymentMessage = (
	code: string | null,
	source: PaymentErrorSource,
): string =>
	(code === null ? undefined : definitionFor(code, source)?.customerMessage) ??
	GENERIC_CUSTOMER_PAYMENT_MESSAGE;

/** The action and agent block for a payment error code in the source's wording, or for an HTTP API error code; `undefined` when the code has none. */
export const guidanceForErrorCode = (
	code: string,
	source?: PaymentErrorSource,
): ErrorGuidance | undefined => {
	const definition =
		source === undefined ? undefined : definitionFor(code, source);
	if (definition) return { action: definition.action, agent: definition.agent };
	return apiGuidanceForErrorCode(code, source?.errors);
};

export const apiGuidanceForErrorCode = (
	code: string,
	errors?: ProviderErrors,
): ErrorGuidance | undefined => {
	const guidance = errors?.apiGuidance;
	if (guidance && Object.hasOwn(guidance, code)) {
		const entry = guidance[code];
		const agent = readAgentGuidance(entry?.agent);
		if (entry && agent) return { action: entry.action, agent };
	}
	return Object.hasOwn(API_ERROR_GUIDANCE, code)
		? API_ERROR_GUIDANCE[code]
		: undefined;
};
