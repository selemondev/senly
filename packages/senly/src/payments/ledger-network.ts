import type { LedgerNetwork } from "@/core/ledger";
import { describeProviders } from "@/core/providers/catalog";

export const ledgerNetwork = (provider: string): LedgerNetwork => {
	const networks =
		describeProviders().find((entry) => entry.adapterId === provider)
			?.networks ?? [];
	return {
		provider,
		name: networks.length === 1 ? (networks[0]?.name ?? provider) : provider,
	};
};
