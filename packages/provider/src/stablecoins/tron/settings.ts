import { trimTrailing } from "@senly/shared";

import type {
	EnvSnapshot,
	NetworkReport,
	ProvidersReport,
	VariableIssue,
} from "../../configuration/catalog";
import { invalidVariable } from "../../configuration/issues";
import { providerNetworkPinKey } from "../accounts";
import { TRON_NETWORKS, type TronRegistryNetwork } from "../networks/registry";
import { canonicalTronAddress } from "./address";
import type { TronFamilySource } from "./family";
import type { TronActiveNetworkConfig } from "./index";

export const TRON_PROVIDER_ID = "TRON" as const;

export interface TronNetworkVariables {
	readonly address: string;
	readonly apiKey: string;
	readonly apiUrl: string;
	readonly verifyUrl: string;
	readonly assets: string;
}

export const tronNetworkVariables = (slug: string): TronNetworkVariables => {
	const upper = slug.toUpperCase();
	return {
		address: `SENLY_${upper}_ADDRESS`,
		apiKey: `SENLY_${upper}_API_KEY`,
		apiUrl: `SENLY_${upper}_API_URL`,
		verifyUrl: `SENLY_${upper}_VERIFY_URL`,
		assets: `SENLY_${upper}_ASSETS`,
	};
};

const sourceHref = (raw: string): string | null => {
	try {
		const url = new URL(raw);
		url.hash = "";
		url.hostname = trimTrailing(url.hostname, ".");
		return url.protocol === "https:" || url.protocol === "http:"
			? url.href
			: null;
	} catch {
		return null;
	}
};

export const validateTronNetwork = (
	network: { readonly slug: string; readonly api_url: string },
	env: EnvSnapshot,
): VariableIssue[] => {
	const vars = tronNetworkVariables(network.slug);
	const issues: VariableIssue[] = [];
	const rawAddress = env[vars.address]?.trim() ?? "";
	if (rawAddress !== "" && canonicalTronAddress(rawAddress) === null) {
		issues.push(
			invalidVariable(vars.address, "STABLECOIN_RECEIVING_ADDRESS_INVALID"),
		);
	}
	const apiUrl = env[vars.apiUrl]?.trim() ?? "";
	const apiHref = sourceHref(apiUrl || network.api_url);
	if (apiUrl !== "" && apiHref === null) {
		issues.push(invalidVariable(vars.apiUrl, "STABLECOIN_RPC_URL_INVALID"));
	}
	const verifyUrl = env[vars.verifyUrl]?.trim() ?? "";
	const verifyHref = sourceHref(verifyUrl);
	if (verifyUrl !== "" && (verifyHref === null || verifyHref === apiHref)) {
		issues.push(invalidVariable(vars.verifyUrl, "STABLECOIN_RPC_URL_INVALID"));
	}
	return issues;
};

export const tronSources = (
	network: { readonly slug: string; readonly api_url: string },
	env: EnvSnapshot,
): readonly TronFamilySource[] => {
	const vars = tronNetworkVariables(network.slug);
	const apiKey = env[vars.apiKey]?.trim() ?? "";
	const apiUrl = env[vars.apiUrl]?.trim() || network.api_url;
	const verifyUrl = env[vars.verifyUrl]?.trim() ?? "";
	const sources: TronFamilySource[] = [
		{ url: apiUrl, apiKey: apiKey === "" ? null : apiKey },
	];
	if (verifyUrl !== "") sources.push({ url: verifyUrl, apiKey: null });
	return sources;
};

const tronConfig = (
	env: EnvSnapshot,
	network: TronRegistryNetwork,
	networkReport: NetworkReport,
	receivingAccount: string | null,
): TronActiveNetworkConfig | null => {
	if (receivingAccount === null) return null;
	const selected = new Set(networkReport.assets);
	const assets = network.assets.filter((asset) => selected.has(asset.symbol));
	if (assets.length === 0) return null;
	return {
		network,
		receivingAccount,
		sources: tronSources(network, env),
		assets,
	};
};

export const parseActiveTronNetworks = (
	env: EnvSnapshot,
	report: ProvidersReport,
): readonly TronActiveNetworkConfig[] => {
	const provider = report.providers.find(
		(entry) => entry.adapterId === TRON_PROVIDER_ID,
	);
	if (provider === undefined || provider.status !== "active") return [];
	const active: TronActiveNetworkConfig[] = [];
	for (const networkReport of provider.networks) {
		if (networkReport.state !== "active") continue;
		const network = TRON_NETWORKS.find((item) => item.id === networkReport.id);
		if (network === undefined) continue;
		const vars = tronNetworkVariables(network.slug);
		const config = tronConfig(
			env,
			network,
			networkReport,
			canonicalTronAddress(env[vars.address] ?? ""),
		);
		if (config !== null) active.push(config);
	}
	return active;
};

export const parseWatchOnlyTronNetworks = (
	env: EnvSnapshot,
	report: ProvidersReport,
	pins: Readonly<Record<string, string>> | undefined,
): readonly TronActiveNetworkConfig[] => {
	if (pins === undefined) return [];
	const provider = report.providers.find(
		(entry) => entry.adapterId === TRON_PROVIDER_ID,
	);
	if (provider === undefined) return [];
	const watchOnly: TronActiveNetworkConfig[] = [];
	for (const networkReport of provider.networks) {
		if (
			networkReport.state !== "account_pending" ||
			!networkReport.reasons.some(
				(reason) => reason.type === "receiving_account_changed",
			)
		) {
			continue;
		}
		const network = TRON_NETWORKS.find((item) => item.id === networkReport.id);
		if (network === undefined) continue;
		const pinKey = providerNetworkPinKey(TRON_PROVIDER_ID, network.id);
		const rawPin = Object.hasOwn(pins, pinKey)
			? pins[pinKey]
			: Object.hasOwn(pins, network.id)
				? pins[network.id]
				: undefined;
		if (rawPin === undefined) continue;
		const config = tronConfig(
			env,
			network,
			networkReport,
			canonicalTronAddress(rawPin),
		);
		if (config !== null) watchOnly.push(config);
	}
	return watchOnly;
};
