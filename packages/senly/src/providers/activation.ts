import type {
	Catalog,
	CatalogNetwork,
	EnvSnapshot,
	InstanceMode,
	VariableIssue,
	NetworkReport,
	NetworkState,
	PeerResult,
	ProviderPort,
	ProvidersReport,
	Reason,
	Requirement,
} from "./types";

interface ActivationInput {
	catalog: Catalog;
	env: EnvSnapshot;
	baseURL: string | null;
	storedMode: InstanceMode | null;
}

interface RequirementResult {
	touched: boolean;
	missing: readonly string[];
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
	const missing: string[] = [];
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
			missing.push(
				...requirement.variables.filter((name) => !isSet(env, name)),
			);
		} else if (set.length === 0 && requirement.variables[0] !== undefined) {
			missing.push(requirement.variables[0]);
		}
	}
	return { touched, missing };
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

const selectAssets = (
	env: EnvSnapshot,
	network: CatalogNetwork,
): { assets: readonly string[]; invalid: VariableIssue | null } => {
	const symbols = network.assets.map((asset) => asset.symbol);
	const variable = assetsVariable(network);
	if (variable === null || !Object.hasOwn(env, variable)) {
		return { assets: symbols, invalid: null };
	}
	const raw = env[variable] ?? "";
	const invalid = (code: string) => ({
		assets: [],
		invalid: { kind: "invalid_variable" as const, variable, code },
	});
	if (raw.trim() === "") return invalid("ASSETS_EMPTY");
	const entries = raw.split(",").map((entry) => entry.trim());
	if (entries.some((entry) => entry === ""))
		return invalid("ASSETS_ENTRY_EMPTY");
	if (new Set(entries).size !== entries.length) {
		return invalid("ASSETS_DUPLICATE");
	}
	if (entries.some((entry) => !symbols.includes(entry))) {
		return invalid("ASSETS_UNKNOWN");
	}
	return { assets: entries, invalid: null };
};

interface NetworkVariables {
	set: boolean;
	issues: readonly VariableIssue[];
	assets: readonly string[];
}

const readNetwork = (
	input: Pick<ActivationInput, "env" | "baseURL">,
	network: CatalogNetwork,
): NetworkVariables => {
	const { env } = input;
	const set = networkVariables(network).some((name) =>
		name === assetsVariable(network)
			? Object.hasOwn(env, name)
			: isSet(env, name),
	);
	const selection = selectAssets(env, network);
	return {
		set,
		issues: [
			...evaluate(env, network.required.requirements).missing.map(
				(variable): VariableIssue => ({ kind: "missing_variable", variable }),
			),
			...network.validate(env, { baseURL: input.baseURL }),
			...(selection.invalid ? [selection.invalid] : []),
		],
		assets: selection.assets,
	};
};

const instanceMode = (input: ActivationInput): InstanceMode | "none" => {
	let mode: InstanceMode | "none" = "none";
	for (const network of input.catalog.flatMap((entry) => entry.networks)) {
		if (!readNetwork(input, network).set) continue;
		if (network.mode(input.env) === "live") return "live";
		mode = "test";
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
): boolean => {
	const variables = readNetwork(input, network);
	return (
		variables.set &&
		variables.issues.length === 0 &&
		modeBlock(input, mode, network) === null
	);
};

export const peersToLoad = (input: ActivationInput): readonly string[] => {
	const mode = instanceMode(input);
	return input.catalog
		.filter(
			(entry) =>
				entry.peers.length > 0 &&
				entry.networks.some((network) => isReady(input, mode, network)),
		)
		.map((entry) => entry.key);
};

const networkReport = (
	input: ActivationInput & {
		peers: Readonly<Record<string, PeerResult>>;
		pins: Readonly<Record<string, string>>;
	},
	mode: InstanceMode | "none",
	providerKey: string,
	network: CatalogNetwork,
): NetworkReport => {
	const { env } = input;
	const variables = readNetwork(input, network);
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

	if (!variables.set) return inactive("unset", []);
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
	const peer = input.peers[providerKey];
	if (peer !== undefined && peer.kind !== "loaded") {
		return inactive("peer_missing", [peer]);
	}
	const pin = Object.hasOwn(input.pins, network.id)
		? input.pins[network.id]
		: undefined;
	if (
		pin !== undefined &&
		network.receivingAccountVariable !== null &&
		env[network.receivingAccountVariable]?.trim() !== pin
	) {
		return inactive("account_pending", [{ kind: "receiving_account_changed" }]);
	}

	const ports: ProviderPort[] = [network.required.port];
	const warnings: Reason[] = [];
	for (const group of network.optional) {
		const result = evaluate(env, group.requirements);
		if (result.missing.length === 0) ports.push(group.port);
		else if (result.touched) {
			warnings.push(
				...result.missing.map((variable): Reason => ({
					kind: "missing_variable",
					variable,
				})),
			);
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
		const peer = input.peers[entry.key];
		const networks = entry.networks.map((network) => {
			const report = networkReport(input, mode, entry.key, network);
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
		providers,
	};
};
