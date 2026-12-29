import type {
	CatalogNetwork,
	EnvSnapshot,
	NetworkReport,
	ProvidersReport,
	VariableIssue,
} from "../../configuration/catalog";
import { pinnedAccount } from "../accounts";
import type {
	StablecoinRegistryAsset,
	StablecoinRegistryNetwork,
} from "./registry";

export function networkAccess(network: NetworkReport) {
	if (network.state === "active") return "active";
	if (
		network.state === "account_pending" &&
		network.reasons.some(
			(reason) => reason.type === "receiving_account_changed",
		)
	)
		return "watch_only";
	return "inactive";
}

export interface NetworkConfig<Network extends StablecoinRegistryNetwork> {
	readonly network: Network;
	readonly receivingAccount: string;
	readonly assets: readonly StablecoinRegistryAsset[];
}

type NetworkAccess = Exclude<ReturnType<typeof networkAccess>, "inactive">;
type Pins = Readonly<Record<string, string>>;

export function defineNetworkSettings<
	Network extends StablecoinRegistryNetwork,
	Config extends NetworkConfig<Network>,
>(definition: {
	providerId: string;
	networks: readonly Network[];
	required(slug: string): { address: string; connection: string };
	canonicalAccount(value: string): string | null;
	validate(network: Network, env: EnvSnapshot): VariableIssue[];
	unissuedAssetSymbols?: readonly string[];
	configure(
		config: NetworkConfig<Network>,
		env: EnvSnapshot,
		access: NetworkAccess,
	): Config | null;
}) {
	const {
		providerId,
		networks,
		canonicalAccount,
		validate,
		required,
		configure,
		unissuedAssetSymbols,
	} = definition;
	const catalog = Object.freeze(
		networks.map((network): CatalogNetwork => {
			const { address, connection } = required(network.slug);
			return {
				id: network.id,
				slug: network.slug,
				name: network.name,
				...(network.local && { local: true }),
				flow: "PAYER_TRANSFER",
				assets: network.assets.map(({ symbol, unit }) => ({ symbol, unit })),
				assetSelection: true,
				unissuedAssetCode: "STABLECOIN_ASSET_NOT_ISSUED_ON_NETWORK",
				...(unissuedAssetSymbols && { unissuedAssetSymbols }),
				receivingAccountVariable: address,
				canonicalAccount,
				explorerTxTemplate: network.explorer_tx_template || null,
				mode: () => (network.testnet ? "test" : "live"),
				required: {
					name: "collect",
					port: "collect",
					warnWhenUnset: false,
					requirements: [{ type: "all", variables: [address, connection] }],
				},
				optional: [],
				validate: (env) => validate(network, env),
			};
		}),
	);

	function select(
		env: EnvSnapshot,
		report: ProvidersReport,
		access: NetworkAccess,
		pins?: Pins,
	): readonly Config[] {
		const provider = report.providers.find(
			(entry) => entry.adapterId === providerId,
		);
		if (!provider || (access === "active" && provider.status !== "active"))
			return [];
		const selected: Config[] = [];
		for (const entry of provider.networks) {
			if (networkAccess(entry) !== access) continue;
			const network = networks.find((candidate) => candidate.id === entry.id);
			if (!network) continue;
			const address =
				access === "watch_only"
					? pinnedAccount(pins, providerId, network.id)
					: (env[required(network.slug).address] ?? "");
			if (address === undefined) continue;
			const receivingAccount = canonicalAccount(address);
			if (receivingAccount === null) continue;
			const symbols = new Set(entry.assets);
			const assets = network.assets.filter((asset) =>
				symbols.has(asset.symbol),
			);
			if (!assets.length) continue;
			const config = configure(
				{ network, receivingAccount, assets },
				env,
				access,
			);
			if (config) selected.push(config);
		}
		return selected;
	}
	return {
		catalog,
		select,
		active: (env: EnvSnapshot, report: ProvidersReport) =>
			select(env, report, "active"),
		watchOnly: (
			env: EnvSnapshot,
			report: ProvidersReport,
			pins: Pins | undefined,
		) => select(env, report, "watch_only", pins),
	};
}
