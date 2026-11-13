import { PaymentProviders } from "@senly/shared";

import type { ProviderAdapter, ProviderId } from "../../types";
import { DARAJA_ERROR_ADAPTER } from "../daraja/error-codes";

const PROVIDERS: Readonly<Record<string, ProviderAdapter>> = {
	[PaymentProviders.DARAJA]: DARAJA_ERROR_ADAPTER,
};

export const getProviderAdapter = (id: ProviderId): ProviderAdapter =>
	PROVIDERS[id] ?? {
		id,
		mapErrorCode: () => "unknown_error",
		mapReversalErrorCode: () => "unknown_error",
	};
