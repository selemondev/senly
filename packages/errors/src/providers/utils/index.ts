import { PaymentProviders } from "@senly/shared";

import type { ProviderAdapter, ProviderId } from "../../types";
import { DARAJA_ERROR_ADAPTER } from "../daraja/error-codes";
export const PROVIDERS: Record<ProviderId, ProviderAdapter> = {
	[PaymentProviders.DARAJA]: DARAJA_ERROR_ADAPTER,
};
export const getProviderAdapter = (id: ProviderId) => PROVIDERS[id];
