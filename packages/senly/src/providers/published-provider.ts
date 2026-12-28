import { currencyExponent, DEFAULT_CURRENCY } from "@senly/shared";

import type { Metadata } from "@/core/utils/metadata";

export const PUBLISHED_PROVIDER_ADAPTER_ID = "DARAJA";

export const publishedAmountStep = (
	currency: string = DEFAULT_CURRENCY,
): number =>
	currency === DEFAULT_CURRENCY ? 10 ** currencyExponent(currency) : 1;

export function publishedPromptMetadata(
	attempt: { provider: string; flow: string },
	reference: string | null,
): Metadata {
	return attempt.provider === PUBLISHED_PROVIDER_ADAPTER_ID &&
		attempt.flow === "PUSH_PROMPT" &&
		reference !== null
		? { checkout_request_id: reference }
		: {};
}
