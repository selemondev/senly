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
import { createEvmAdapter, createEvmTwin, isViemModule } from "./evm";
import { settings as evmSettings } from "./evm/settings";
import { networkAccess } from "./networks/settings";
import {
	createSolanaAdapter,
	createSolanaTwin,
	isSolanaTokenModule,
	type SolanaFamilyInput,
} from "./solana";
import { settings as solanaSettings } from "./solana/settings";
import { defineTransferProvider } from "./transfer";
import { createTronAdapter, createTronTwin } from "./tron";
import { settings as tronSettings } from "./tron/settings";

const SOLANA_TOKEN_PEER = "@solana-program/token";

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

function defineChain<
	Config,
	Peer extends LoadedPeerModule | null = null,
>(definition: {
	catalog: CatalogEntry<undefined>;
	select(
		env: EnvSnapshot,
		report: ProvidersReport,
		access: "active" | "watch_only",
		pins?: Environment["pins"],
	): readonly Config[];
	twin: () => PaymentProviderAdapter;
	peer?: {
		name: string;
		load: (key: string, loadPeer: LoadPeer) => Promise<LoadedPeerModule | null>;
		accepts: (module: LoadedPeerModule | null) => module is Peer;
	};
	create: (
		input: Pick<Environment, "watchOnly" | "now" | "fetchFn"> & {
			networks: readonly Config[];
		},
		peer: Peer | null,
	) => PaymentProviderAdapter | null;
}) {
	const { catalog, twin, peer, select } = definition;
	function create(
		{ env, report, pins, watchOnly, now, fetchFn }: Environment,
		loaded: Peer | null,
	) {
		const networks = select(
			env,
			report,
			watchOnly ? "watch_only" : "active",
			pins,
		);
		if (!networks.length) return null;
		return definition.create({ networks, watchOnly, now, fetchFn }, loaded);
	}
	return {
		id: catalog.adapterId,
		twin,
		provider: () =>
			defineTransferProvider(catalog, ({ peer: readPeer, ...input }) => {
				if (!peer) return create(input, null);
				const loaded = readPeer(peer.name);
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
	select: evmSettings.select,
	twin: createEvmTwin,
	peer: { name: "viem", load: (key, load) => load(key), accepts: isViemModule },
	create({ networks, now, watchOnly, fetchFn }, viem) {
		return viem
			? createEvmAdapter({ networks, viem, now, watchOnly, fetchFn })
			: null;
	},
});

const solanaChain = defineChain({
	catalog: solanaCatalogEntry,
	select: solanaSettings.select,
	twin: createSolanaTwin,
	peer: {
		name: SOLANA_TOKEN_PEER,
		load: (key, load) => load(key, SOLANA_TOKEN_PEER),
		accepts: isSolanaTokenModule,
	},
	create(input, token) {
		return token ? createSolanaAdapter({ ...input, libs: { token } }) : null;
	},
});

const tronChain = defineChain({
	catalog: tronCatalogEntry,
	select: tronSettings.select,
	twin: createTronTwin,
	create: createTronAdapter,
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
		const watch = report?.networks.some(
			(network) => networkAccess(network) === "watch_only",
		);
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
