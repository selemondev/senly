import { ERROR_TYPE, readAgentGuidance } from "@senly/shared";
import * as z from "zod";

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
import { GENERIC_CUSTOMER_PAYMENT_MESSAGE } from "./shared";
import { ENVELOPE_ERROR_TYPE } from "./types";
import type { ErrorGuidance, PaymentError, ProviderErrorCode } from "./types";
import { normalizeProviderErrorCode } from "./utils";

const isPaymentErrorCode = (code: string): code is PaymentErrorCode =>
	Object.hasOwn(PAYMENT_ERROR_DEFINITIONS, code);

const text = z.string().refine((value) => value.trim().length > 0);
const providerDefinition = z.object({
	code: text,
	type: z.enum(ERROR_TYPE),
	statusCode: z.int().min(400).max(599),
	message: text,
	action: text,
	customerMessage: text,
	url: text,
	agent: z.unknown(),
});

const definitionFor = <Code extends string>(
	code: Code,
	source: PaymentErrorSource,
): PaymentErrorDefinition<Code> | undefined => {
	if (isPaymentErrorCode(code)) {
		return renderPaymentErrorDefinition(
			code,
			source.networkName,
			source.errors.wording,
		);
	}
	const definitions: Readonly<Record<string, PaymentErrorDefinition>> =
		source.errors.definitions ?? {};
	if (!Object.hasOwn(definitions, code)) return undefined;
	const { data } = providerDefinition.safeParse(definitions[code]);
	if (!data || data.code !== code) return undefined;
	const agent = readAgentGuidance(data.agent);
	return agent && { ...data, code, agent };
};

/** The definition a payment error code takes for this source; unknown codes take `unknown_error`. */
export const paymentErrorDefinitionFor = <Code extends string>(
	code: Code,
	source: PaymentErrorSource,
): PaymentErrorDefinition<Code | "unknown_error"> =>
	definitionFor(code, source) ??
	renderPaymentErrorDefinition(
		"unknown_error",
		source.networkName,
		source.errors.wording,
	);

const toPaymentError = <Code extends string>(
	definition: PaymentErrorDefinition<Code>,
	at: Date,
	providerCode: ProviderErrorCode | null,
): PaymentError<Code> => ({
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
export const paymentErrorFor = <Code extends string>(
	code: Code,
	at: Date,
	source: PaymentErrorSource,
	providerCode: ProviderErrorCode | null = null,
): PaymentError<Code | "unknown_error"> =>
	toPaymentError(paymentErrorDefinitionFor(code, source), at, providerCode);

/** A provider result code from one operation, mapped to its payment error; `unmapped` is true when the provider's fallback code stood in. */
export type ProviderPaymentError = {
	error: PaymentError;
	definition: PaymentErrorDefinition;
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
