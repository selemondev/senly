import type { ProviderRegistry } from "@/core/payments/provider-registry";

import { createDarajaRegistry } from "./daraja";

export const createTestPaymentRegistry = (): ProviderRegistry =>
	createDarajaRegistry();
