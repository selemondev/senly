import { ProviderRegistry } from "./provider-registry";
import { createDarajaProvider } from "./providers/daraja-provider";

export {
	type PaymentProvider,
	ProviderCapability,
	type ProviderInitiationContext,
	ProviderRegistry,
} from "./provider-registry";

/** Process-wide; providers register once, at module load. */
export const paymentRegistry = new ProviderRegistry().register(
	createDarajaProvider(),
);
