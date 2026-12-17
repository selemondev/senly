import { ApiError } from "@senly/errors";

import type { ProviderNetworkHealthMethods } from "@/core/db/adapters/internal/provider-network-health";

import { supportsExactV2, type X402Facilitator } from "./facilitator";
import { X402_FACILITATOR_URL_VARIABLE } from "./facilitator-settings";

export const X402_HEALTH_PROVIDER = "X402";

export const X402_CHECK_TIMEOUT_MS = 10_000;

type HealthReader = Pick<
	ProviderNetworkHealthMethods,
	"findProviderNetworkHealth"
>;

export interface X402FacilitatorCheck {
	readonly outcome: "passed" | "failed" | "inconclusive";
	readonly code: string | null;
}

export const checkX402Facilitator = async (
	facilitator: Pick<X402Facilitator, "origin" | "supported">,
	network: string,
	confirmedOrigin: string | null,
	signal?: AbortSignal,
): Promise<X402FacilitatorCheck> => {
	const supported = await facilitator.supported(signal);
	if (!supported.ok) {
		return {
			outcome:
				confirmedOrigin === facilitator.origin ? "inconclusive" : "failed",
			code: "X402_FACILITATOR_UNAVAILABLE",
		};
	}
	return supportsExactV2(supported.value, network)
		? { outcome: "passed", code: null }
		: { outcome: "failed", code: "X402_FACILITATOR_KIND_MISSING" };
};

export const assertX402NetworkHealthy = async (
	health: HealthReader,
	network: string,
): Promise<void> => {
	const row = await health.findProviderNetworkHealth(
		X402_HEALTH_PROVIDER,
		network,
	);
	if (row?.status === "healthy") return;
	throw new ApiError(
		`x402 payments on ${network} are unavailable because the token or facilitator check has not passed. Try again later.`,
		"PAYMENT_NETWORK_UNAVAILABLE",
		503,
		{ network, code: row?.code ?? null },
	);
};

export const assertX402Available = async (
	input: { facilitator: X402Facilitator | null; health: HealthReader },
	network: string,
): Promise<void> => {
	if (input.facilitator === null) {
		throw new ApiError(
			`x402 payments on ${network} are unavailable because ${X402_FACILITATOR_URL_VARIABLE} is not set to a valid facilitator URL.`,
			"PAYMENT_NETWORK_UNAVAILABLE",
			503,
			{ network, code: "X402_FACILITATOR_NOT_CONFIGURED" },
		);
	}
	await assertX402NetworkHealthy(input.health, network);
};
