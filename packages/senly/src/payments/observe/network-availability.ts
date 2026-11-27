import type { ProviderNetworkHealthRecord } from "@/core/db/adapters/internal/provider-network-health";
import type {
	NetworkOwner,
	PaymentMethodRouter,
} from "@/core/payments/payment-method-router";
import type { BuyerPaymentOption } from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";
import type { RedisClient } from "@/core/types/redis";

import { getOptionalRedis, hasWorkerHeartbeat } from "./worker-heartbeat";

export interface NetworkAvailabilityContext {
	internalAdapter?: Partial<Pick<InternalAdapter, "findProviderNetworkHealth">>;
	redis?: RedisClient | null;
}

export const isNetworkAvailableForPayment = async (
	context: NetworkAvailabilityContext,
	owner: NetworkOwner,
	options: { readonly testClock: boolean },
): Promise<boolean> => {
	if (options.testClock || owner.network.flow !== "PAYER_TRANSFER") {
		return true;
	}
	const findHealth = context.internalAdapter?.findProviderNetworkHealth;
	if (!findHealth) {
		return false;
	}
	const health = await findHealth(owner.adapter.id, owner.network.id);
	if (health === null || health.status !== "healthy") {
		return false;
	}
	const redis =
		context.redis !== undefined ? context.redis : getOptionalRedis();
	return hasWorkerHeartbeat(redis, owner.adapter.id, owner.network.slug);
};

export const findNetworkOutage = async (
	context: NetworkAvailabilityContext,
	provider: string,
	network: string,
	options: { readonly testClock: boolean },
): Promise<ProviderNetworkHealthRecord | null> => {
	if (options.testClock) return null;
	const findHealth = context.internalAdapter?.findProviderNetworkHealth;
	if (!findHealth) return null;
	const health = await findHealth(provider, network);
	return health?.status === "unhealthy" ? health : null;
};

export const isNetworkUnhealthy = async (
	context: NetworkAvailabilityContext,
	provider: string,
	network: string,
	options: { readonly testClock: boolean },
): Promise<boolean> =>
	(await findNetworkOutage(context, provider, network, options)) !== null;

export const filterBuyerPaymentOptions = async (
	context: NetworkAvailabilityContext,
	router: PaymentMethodRouter,
	options: readonly BuyerPaymentOption[],
	scope: { readonly testClock: boolean },
): Promise<BuyerPaymentOption[]> => {
	const filtered: BuyerPaymentOption[] = [];
	const availabilityCache = new Map<string, boolean>();

	const isAvailable = async (networkId: string): Promise<boolean> => {
		const cached = availabilityCache.get(networkId);
		if (cached !== undefined) return cached;
		const owner = router.byNetwork(networkId, { testClock: scope.testClock });
		const available =
			owner !== null &&
			(await isNetworkAvailableForPayment(context, owner, {
				testClock: scope.testClock,
			}));
		availabilityCache.set(networkId, available);
		return available;
	};

	for (const group of options) {
		if (group.type !== "stablecoin") {
			filtered.push(group);
			continue;
		}
		const availableNetworks = [];
		for (const network of group.networks) {
			if (await isAvailable(network.id)) {
				availableNetworks.push(network);
			}
		}
		if (availableNetworks.length > 0) {
			filtered.push({
				...group,
				networks: availableNetworks,
			});
		}
	}

	return filtered;
};
