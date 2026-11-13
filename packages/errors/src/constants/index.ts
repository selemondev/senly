import { PaymentProviders } from "@senly/shared";

import { DARAJA_ERROR_REGISTRY } from "../providers/daraja/registry";
import type { IndexableRegistry, ProviderId } from "../types";

const ERROR_REGISTRY: Readonly<Record<string, IndexableRegistry>> = {
	[PaymentProviders.DARAJA]: DARAJA_ERROR_REGISTRY,
};

// Trade-off: a provider without its own registry reuses the Daraja texts, so its messages mention M-PESA.
export const registryFor = (provider: ProviderId): IndexableRegistry =>
	ERROR_REGISTRY[provider] ?? DARAJA_ERROR_REGISTRY;
