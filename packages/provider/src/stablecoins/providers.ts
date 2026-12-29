import type {
	CatalogEntry,
	EnvSnapshot,
	LoadedPeerModule,
	ProvidersReport,
} from "../configuration/catalog";
import {
	evmCatalogEntry,
	solanaCatalogEntry,
	tronCatalogEntry,
} from "./catalog";
import type { PaymentProviderAdapter } from "./contract";
import {
	createEvmAdapterFromEnv,
	createEvmTwin,
	createWatchOnlyEvmAdapterFromEnv,
	isViemModule,
} from "./evm";
import {
	createSolanaAdapter,
	createSolanaTwin,
	isSolanaTokenModule,
	parseActiveSolanaNetworks,
	parseWatchOnlySolanaNetworks,
	type SolanaFamilyInput,
} from "./solana";
import { defineTransferProvider } from "./transfer";
import {
	createTronAdapter,
	createTronTwin,
	parseActiveTronNetworks,
	parseWatchOnlyTronNetworks,
} from "./tron";

const SOLANA_TOKEN_PEER = "@solana-program/token";

const hasChangedAccount = (
	report: ProvidersReport["providers"][number] | undefined,
): boolean =>
	report?.networks.some(
		(network) =>
			network.state === "account_pending" &&
			network.reasons.some(
				(reason) => reason.type === "receiving_account_changed",
			),
	) ?? false;

type LoadPeer = (
	providerKey: string,
	peerName?: string,
) => Promise<LoadedPeerModule | null>;
interface Environment {
	readonly env: EnvSnapshot;
	readonly report: ProvidersReport;
	readonly pins?: Readonly<Record<string, string>>;
	readonly now?: () => Date;
	readonly fetchFn?: SolanaFamilyInput["fetchFn"];
	readonly watchOnly?: boolean;
}

function defineChain<Peer extends LoadedPeerModule | null = null>(definition: {
	catalog: CatalogEntry<undefined>;
	twin: () => PaymentProviderAdapter;
	peer?: {
		name: string;
		load: (key: string, loadPeer: LoadPeer) => Promise<LoadedPeerModule | null>;
		accepts: (module: LoadedPeerModule | null) => module is Peer;
	};
	create: (
		input: Environment,
		peer: Peer | null,
	) => PaymentProviderAdapter | null;
}) {
	const { catalog, twin, peer, create } = definition;
	return {
		id: catalog.adapterId,
		twin,
		provider: () =>
			defineTransferProvider(catalog, ({ peer: read, ...input }) => {
				if (!peer) return create(input, null);
				const loaded = read(peer.name);
				if (!peer.accepts(loaded))
					throw new TypeError("Invalid " + peer.name + " package.");
				return create(input, loaded);
			}),
		async connect(key: string, loadPeer: LoadPeer) {
			if (!peer) return (input: Environment) => create(input, null);
			const loaded = await peer.load(key, loadPeer);
			if (!peer.accepts(loaded)) return null;
			return (input: Environment) => create(input, loaded);
		},
	};
}

const evmChain = defineChain({
	catalog: evmCatalogEntry,
	twin: createEvmTwin,
	peer: { name: "viem", load: (key, load) => load(key), accepts: isViemModule },
	create({ env, report, pins, now, watchOnly }, viem) {
		if (!viem) return null;
		return watchOnly
			? createWatchOnlyEvmAdapterFromEnv({ env, report, viem, now, pins })
			: createEvmAdapterFromEnv({ env, report, viem, now });
	},
});

const solanaChain = defineChain({
	catalog: solanaCatalogEntry,
	twin: createSolanaTwin,
	peer: {
		name: SOLANA_TOKEN_PEER,
		load: (key, load) => load(key, SOLANA_TOKEN_PEER),
		accepts: isSolanaTokenModule,
	},
	create({ env, report, pins, now, watchOnly, fetchFn }, token) {
		if (!token) return null;
		const networks = watchOnly
			? parseWatchOnlySolanaNetworks(env, report, pins)
			: parseActiveSolanaNetworks(env, report);
		return networks.length
			? createSolanaAdapter({
					libs: { token },
					networks,
					now,
					watchOnly,
					fetchFn,
				})
			: null;
	},
});

const tronChain = defineChain({
	catalog: tronCatalogEntry,
	twin: createTronTwin,
	create({ env, report, pins, now, watchOnly, fetchFn }) {
		const networks = watchOnly
			? parseWatchOnlyTronNetworks(env, report, pins)
			: parseActiveTronNetworks(env, report);
		return networks.length
			? createTronAdapter({ networks, now, watchOnly, fetchFn })
			: null;
	},
});

export const evm = evmChain.provider;
export const solana = solanaChain.provider;
export const tron = tronChain.provider;
const chains = [evmChain, solanaChain, tronChain];

export interface ConfiguredStablecoinAdapters {
	readonly live: readonly PaymentProviderAdapter[];
	readonly watchOnly: readonly PaymentProviderAdapter[];
	readonly twins: readonly PaymentProviderAdapter[];
	readonly wording: readonly PaymentProviderAdapter[];
}

export const createConfiguredStablecoinAdapters = async (input: {
	readonly env: EnvSnapshot;
	readonly report: ProvidersReport;
	readonly pins?: Readonly<Record<string, string>>;
	readonly loadPeer: LoadPeer;
	readonly includeTwins: boolean;
}): Promise<ConfiguredStablecoinAdapters> => {
	const live: PaymentProviderAdapter[] = [];
	const watchOnly: PaymentProviderAdapter[] = [];
	const twins: PaymentProviderAdapter[] = [];
	const wording: PaymentProviderAdapter[] = [];
	for (const chain of chains) {
		const report = input.report.providers.find(
			(provider) => provider.adapterId === chain.id,
		);
		const twin = chain.twin();
		wording.push(twin);
		const watch = hasChangedAccount(report);
		if (!report || (report.status !== "active" && !watch)) {
			if (input.includeTwins) twins.push(twin);
			continue;
		}
		const create = await chain.connect(report.key, input.loadPeer);
		if (!create) continue;
		if (report.status === "active") {
			const adapter = create(input);
			if (adapter) live.push(adapter);
		}
		if (watch) {
			const adapter = create({ ...input, watchOnly: true });
			if (adapter) watchOnly.push(adapter);
		}
	}
	return { live, watchOnly, twins, wording };
};

export const createStablecoinAdapterForCheck = async (input: {
	readonly adapterId: string;
	readonly env: EnvSnapshot;
	readonly report: ProvidersReport;
	readonly loadPeer: LoadPeer;
	readonly fetchFn?: SolanaFamilyInput["fetchFn"];
}): Promise<PaymentProviderAdapter | null> => {
	const chain = chains.find((entry) => entry.id === input.adapterId);
	const report = input.report.providers.find(
		(provider) => provider.adapterId === input.adapterId,
	);
	if (!chain || report?.status !== "active") return null;
	const create = await chain.connect(report.key, input.loadPeer);
	return create?.(input) ?? null;
};
