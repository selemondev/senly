import { ApiError } from "@senly/errors";
import { CollectionMethod, type Currency } from "@senly/shared";

import { currencySupportsPushPrompt } from "@/core/providers/catalog";

export const assertPushPromptCurrencyAvailable = (
	currency: Currency | string,
): void => {
	if (!currencySupportsPushPrompt(currency)) {
		throw new ApiError(
			`Push-prompt collection is not available for ${currency}; use SEND_INVOICE instead`,
			"COLLECTION_METHOD_NOT_AVAILABLE",
			400,
			{ currency },
		);
	}
};

export const assertCollectionMethodAvailable = (
	collectionMethod: string,
	currency: Currency | string,
): void => {
	if (collectionMethod !== CollectionMethod.SEND_INVOICE) {
		throw new ApiError(
			`Collection method '${collectionMethod}' is not available for ${currency}; use SEND_INVOICE instead`,
			"COLLECTION_METHOD_NOT_AVAILABLE",
			400,
			{ currency },
		);
	}
};
