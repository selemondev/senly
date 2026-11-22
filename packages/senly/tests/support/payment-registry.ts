import type { ProviderRegistry } from "@/core/payments/provider-registry";

import { createMpesaRegistry } from "./mpesa";

export const createTestPaymentRegistry = (): ProviderRegistry =>
	createMpesaRegistry();
