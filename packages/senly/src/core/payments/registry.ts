import { ProviderRegistry } from "./provider-registry";
import { createDarajaProvider } from "./providers/daraja-provider";

export {
	type PaymentProvider,
	ProviderCapability,
	type ProviderInitiationContext,
	ProviderRegistry,
} from "./provider-registry";

/**
 * The process-wide payment provider registry. Providers register here once, at
 * module load; the engine routes through `paymentRegistry.resolve(...)` instead
 * of branching on provider names. Adding a provider is a `.register(...)` call,
 * not an edit to the dispatch path.
 */
export const paymentRegistry = new ProviderRegistry().register(
	createDarajaProvider(),
);
