import { ApiError } from "@senly/errors";

import type { ProviderNetworkHealthMethods } from "@/core/db/adapters/internal/provider-network-health";

export const X402_HEALTH_PROVIDER = "X402";

export const X402_CHECK_TIMEOUT_MS = 10_000;

export const assertX402NetworkHealthy = async (
	health: Pick<ProviderNetworkHealthMethods, "findProviderNetworkHealth">,
	network: string,
): Promise<void> => {
	const row = await health.findProviderNetworkHealth(
		X402_HEALTH_PROVIDER,
		network,
	);
	if (row?.status === "healthy") return;
	throw new ApiError(
		`x402 payments on ${network} are unavailable because the token check has not passed. Try again later.`,
		"PAYMENT_NETWORK_UNAVAILABLE",
		503,
		{ network, code: row?.code ?? null },
	);
};
