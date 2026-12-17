import {
	readX402FacilitatorSettings,
	x402Report,
} from "@/core/payments/x402/facilitator-settings";

import { accountsMatch, providerNetworkPinKey } from "./account-match";
import { invalidVariable } from "./reasons";
import type {
	Catalog,
	CatalogNetwork,
	EnvSnapshot,
	InstanceMode,
	InvalidVariableCode,
	NetworkReport,
	NetworkState,
	PeerResult,
	ProviderPort,
	ProvidersReport,
	Reason,
	Requirement,
	VariableGroup,
	VariableIssue,
} from "./types";

type MissingVariable = Extract<Reason, { kind: "missing_variable" }>;

interface ActivationInput {
	catalog: Catalog;
	env: EnvSnapshot;
	baseURL: string | null;
	storedMode: InstanceMode | null;
}

interface RequirementResult {
	touched: boolean;
	missing: readonly MissingVariable[];
}

const isSet = (env: EnvSnapshot, name: string): boolean =>
	(env[name]?.trim() ?? "") !== "";

const requirementVariables = (requirement: Requirement): string[] =>
	requirement.kind === "fallback"
		? [
				...requirement.prefer.flatMap(requirementVariables),
				...requirement.otherwise.flatMap(requirementVariables),
			]
		: [...requirement.variables];

const evaluate = (
	env: EnvSnapshot,
	requirements: readonly Requirement[],
): RequirementResult => {
	let touched = false;
	const missing: MissingVariable[] = [];
	for (const requirement of requirements) {
		if (requirement.kind === "fallback") {
			const preferred = evaluate(env, requirement.prefer);
			const chosen = preferred.touched
				? preferred
				: evaluate(env, requirement.otherwise);
			touched ||= preferred.touched;
			missing.push(...chosen.missing);
			continue;
		}
		const set = requirement.variables.filter((name) => isSet(env, name));
		touched ||= set.length > 0;
		if (requirement.kind === "all") {
			for (const variable of requirement.variables) {
				if (!isSet(env, variable)) {
					missing.push({ kind: "missing_variable", variable });
				}
			}
			continue;
		}
		const [variable, ...alternatives] = requirement.variables;
		if (set.length === 0 && variable !== undefined) {
			missing.push({ kind: "missing_variable", variable, alternatives });
		}
	}
	return { touched, missing };
};

export const groupMissing = (
	env: EnvSnapshot,
	group: VariableGroup,
): readonly MissingVariable[] => evaluate(env, group.requirements).missing;

export const prefersFallback = (
	env: EnvSnapshot,
	group: VariableGroup,
	preferredVariable: string,
): boolean => {
	const requirement = group.requirements.find(
		(candidate) =>
			candidate.kind === "fallback" &&
			candidate.prefer.some((preferred) =>
				requirementVariables(preferred).includes(preferredVariable),
			),
	);
	return (
		requirement?.kind === "fallback" &&
		evaluate(env, requirement.prefer).touched
	);
};

const assetsVariable = (network: CatalogNetwork): string | null =>
	network.assetSelection ? `SENLY_${network.slug.toUpperCase()}_ASSETS` : null;

export const networkVariables = (network: CatalogNetwork): string[] => {
	const assets = assetsVariable(network);
	return [
		...[network.required, ...network.optional].flatMap((group) =>
			group.requirements.flatMap(requirementVariables),
		),
		...(network.receivingAccountVariable
			? [network.receivingAccountVariable]
			: []),
		...(assets ? [assets] : []),
	];
};

export const catalogVariableNames = (catalog: Catalog): string[] => [
	...new Set([
		"NODE_ENV",
		...catalog.flatMap((entry) => [
			...entry.variables.map((variable) => variable.name),
			...entry.networks.flatMap(networkVariables),
		]),
	]),
];

interface AssetSelection {
	assets: readonly string[];
	invalid: VariableIssue | null;
}

const selectAssets = (
	env: EnvSnapshot,
	network: CatalogNetwork,
	providerSymbols: ReadonlySet<string>,
): AssetSelection => {
	const symbols = network.assets.map((asset) => asset.symbol);
	const variable = assetsVariable(network);
	if (variable === null || !Object.hasOwn(env, variable)) {
		return { assets: symbols, invalid: null };
	}
	const raw = env[variable] ?? "";
	const invalid = (code: InvalidVariableCode) => ({
		assets: [],
		invalid: invalidVariable(variable, code),
	});
	if (raw.trim() === "") return invalid("ASSETS_EMPTY");
	const entries = raw.split(",").map((entry) => entry.trim());
	if (entries.some((entry) => entry === ""))
		return invalid("ASSETS_ENTRY_EMPTY");
	if (new Set(entries).size !== entries.length) {
		return invalid("ASSETS_DUPLICATE");
	}
	const unissued = entries.filter((entry) => !symbols.includes(entry));
	if (unissued.length > 0) {
		if (
			network.unissuedAssetCode !== undefined &&
			unissued.some(
				(entry) =>
					providerSymbols.has(entry) ||
					(network.unissuedAssetSymbols?.includes(entry) ?? false),
			)
		) {
			return invalid(network.unissuedAssetCode);
		}
		return invalid("ASSETS_UNKNOWN");
	}
	return { assets: entries, invalid: null };
};

interface NetworkVariables {
	set: boolean;
	issues: readonly VariableIssue[];
	assets: readonly string[];
}

const entryAssetSymbols = (
	networks: readonly CatalogNetwork[],
): ReadonlySet<string> =>
	new Set(
		networks.flatMap((network) => network.assets.map((asset) => asset.symbol)),
	);

const readNetwork = (
	input: Pick<ActivationInput, "env" | "baseURL">,
	network: CatalogNetwork,
	providerSymbols: ReadonlySet<string>,
): NetworkVariables => {
	const { env } = input;
	const set = networkVariables(network).some((name) =>
		name === assetsVariable(network)
			? Object.hasOwn(env, name)
			: isSet(env, name),
	);
	const selection = selectAssets(env, network, providerSymbols);
	return {
		set,
		issues: [
			...evaluate(env, network.required.requirements).missing,
			...network.validate(env, { baseURL: input.baseURL }),
			...(selection.invalid ? [selection.invalid] : []),
		],
		assets: selection.assets,
	};
};

const instanceMode = (input: ActivationInput): InstanceMode | "none" => {
	let mode: InstanceMode | "none" = "none";
	for (const entry of input.catalog) {
		const symbols = entryAssetSymbols(entry.networks);
		for (const network of entry.networks) {
			if (!readNetwork(input, network, symbols).set) continue;
			if (network.mode(input.env) === "live") return "live";
			mode = "test";
		}
	}
	return mode;
};

const modeBlock = (
	input: ActivationInput,
	mode: InstanceMode | "none",
	network: CatalogNetwork,
): Reason | null => {
	if (
		input.storedMode !== null &&
		mode !== "none" &&
		mode !== input.storedMode
	) {
		return { kind: "instance_mode_changed", stored: input.storedMode };
	}
	if (mode === "live" && network.mode(input.env) === "test") {
		return { kind: "test_network_on_live_instance" };
	}
	return null;
};

const isReady = (
	input: ActivationInput,
	mode: InstanceMode | "none",
	network: CatalogNetwork,
	providerSymbols: ReadonlySet<string>,
): boolean => {
	const variables = readNetwork(input, network, providerSymbols);
	return (
		variables.set &&
		variables.issues.length === 0 &&
		modeBlock(input, mode, network) === null
	);
};

export const peersToLoad = (input: ActivationInput): readonly string[] => {
	const mode = instanceMode(input);
	return input.catalog
		.filter((entry) => {
			if (entry.peers.length === 0) return false;
			const symbols = entryAssetSymbols(entry.networks);
			return entry.networks.some((network) =>
				isReady(input, mode, network, symbols),
			);
		})
		.map((entry) => entry.key);
};

const networkReport = (
	input: ActivationInput & {
		peers: Readonly<Record<string, PeerResult>>;
		pins: Readonly<Record<string, string>>;
	},
	mode: InstanceMode | "none",
	providerKey: string,
	adapterId: string,
	network: CatalogNetwork,
	providerSymbols: ReadonlySet<string>,
): NetworkReport => {
	const { env } = input;
	const variables = readNetwork(input, network, providerSymbols);
	const base = {
		id: network.id,
		slug: network.slug,
		name: network.name,
		mode: network.mode(env),
		assets: variables.assets,
	};
	const inactive = (
		state: NetworkState,
		reasons: readonly Reason[],
	): NetworkReport => ({
		...base,
		state,
		ports: [],
		reasons,
		warnings: [],
	});

	if (!variables.set) {
		return inactive(
			"unset",
			evaluate(env, network.required.requirements).missing,
		);
	}
	const blocked = modeBlock(input, mode, network);
	if (blocked) return inactive("mode_blocked", [blocked]);
	if (variables.issues.length > 0) {
		return inactive(
			variables.issues.some((issue) => issue.kind === "missing_variable")
				? "incomplete"
				: "invalid",
			variables.issues,
		);
	}
	const peer = Object.hasOwn(input.peers, providerKey)
		? input.peers[providerKey]
		: undefined;
	if (peer !== undefined && peer.kind !== "loaded") {
		return inactive("peer_missing", [peer]);
	}
	const pinKey = providerNetworkPinKey(adapterId, network.id);
	const pin = Object.hasOwn(input.pins, pinKey)
		? input.pins[pinKey]
		: Object.hasOwn(input.pins, network.id)
			? input.pins[network.id]
			: undefined;
	if (
		pin !== undefined &&
		network.receivingAccountVariable !== null &&
		!accountsMatch(
			pin,
			env[network.receivingAccountVariable] ?? "",
			network.canonicalAccount,
		)
	) {
		return inactive("account_pending", [{ kind: "receiving_account_changed" }]);
	}

	const ports: ProviderPort[] = [network.required.port];
	const warnings: Reason[] = [];
	for (const group of network.optional) {
		const result = evaluate(env, group.requirements);
		if (result.missing.length === 0) ports.push(group.port);
		else if (result.touched || group.warnWhenUnset) {
			warnings.push(...result.missing);
		}
	}
	return { ...base, state: "active", ports, reasons: [], warnings };
};

export const activate = (
	input: ActivationInput & {
		peers: Readonly<Record<string, PeerResult>>;
		pins: Readonly<Record<string, string>>;
	},
): ProvidersReport => {
	const mode = instanceMode(input);
	const currencies = new Set<string>();
	const providers = input.catalog.map((entry) => {
		const peer = Object.hasOwn(input.peers, entry.key)
			? input.peers[entry.key]
			: undefined;
		const symbols = entryAssetSymbols(entry.networks);
		const networks = entry.networks.map((network) => {
			const report = networkReport(
				input,
				mode,
				entry.key,
				entry.adapterId,
				network,
				symbols,
			);
			if (report.state === "active") {
				for (const asset of network.assets) {
					if (report.assets.includes(asset.symbol)) currencies.add(asset.unit);
				}
			}
			return report;
		});
		return {
			key: entry.key,
			name: entry.name,
			adapterId: entry.adapterId,
			status: networks.some((network) => network.state === "active")
				? ("active" as const)
				: ("inactive" as const),
			packages: entry.peers.map((dependency) => ({
				name: dependency.name,
				range: dependency.range,
				loaded: peer?.kind === "loaded",
			})),
			networks,
		};
	});
	return {
		mode,
		storedMode: input.storedMode,
		currencies: [...currencies].sort(),
		x402: x402Report(
			readX402FacilitatorSettings(input.env, {
				mode,
				storedMode: input.storedMode,
			}),
		),
		providers,
	};
};
