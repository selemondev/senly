import { ProviderRegistry } from "@/core/payments/provider-registry";
import { createDarajaProvider } from "@/core/payments/providers/daraja-provider";
import { createDarajaClient } from "@/core/providers/daraja/client";

export const createTestPaymentRegistry = (): ProviderRegistry =>
	new ProviderRegistry().register(createDarajaProvider(createDarajaClient()));
