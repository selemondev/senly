import { trimTrailing } from "@senly/shared";

import type {
	EnvSnapshot,
	ProvidersReport,
	VariableIssue,
} from "../../configuration/catalog";
import { invalidVariable } from "../../configuration/issues";
import { providerNetworkPinKey } from "../accounts";
import {
	EVM_NETWORKS,
	type EvmRegistryNetwork,
	type StablecoinRegistryAsset,
	type StablecoinRegistryNetwork,
} from "../networks/registry";
import { canonicalEvmAddress, isValidConfiguredEvmAddress } from "./address";

export const EVM_PROVIDER_ID = "EVM" as const;

export interface EvmNetworkVariables {
	readonly address: string;
	readonly rpcUrls: string;
	readonly assets: string;
	readonly refundSources: string;
}

export const evmNetworkVariables = (slug: string): EvmNetworkVariables => {
	const upper = slug.toUpperCase();
	return {
		address: `SENLY_${upper}_ADDRESS`,
		rpcUrls: `SENLY_${upper}_RPC_URLS`,
		assets: `SENLY_${upper}_ASSETS`,
		refundSources: `SENLY_${upper}_REFUND_SOURCES`,
	};
};

export const parseRefundSources = (raw: string): readonly string[] | null => {
	const trimmed = raw.trim();
	if (trimmed === "") return [];
	const sources: string[] = [];
	for (const part of trimmed.split(",").map((entry) => entry.trim())) {
		const canonical = isValidConfiguredEvmAddress(part)
			? canonicalEvmAddress(part)
			: null;
		if (canonical === null) return null;
		sources.push(canonical);
	}
	return sources;
};

export type ParsedRpcUrls =
	| { readonly ok: true; readonly urls: readonly string[] }
	| { readonly ok: false };

export const parseRpcUrls = (raw: string): ParsedRpcUrls => {
	const trimmed = raw.trim();
	if (trimmed === "") return { ok: false };
	const parts = trimmed.split(",").map((part) => part.trim());
	if (parts.some((part) => part === "")) return { ok: false };
	const urls: string[] = [];
	const seen = new Set<string>();
	for (const part of parts) {
		let parsed: URL;
		try {
			parsed = new URL(part);
		} catch {
			return { ok: false };
		}
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
			return { ok: false };
		}
		// URL fragments never reach the RPC server.
		parsed.hash = "";
		parsed.hostname = trimTrailing(parsed.hostname, ".");
		const normalized = parsed.href;
		if (seen.has(normalized)) {
			return { ok: false };
		}
		seen.add(normalized);
		urls.push(part);
	}
	return { ok: true, urls };
};

export const isPublicRpcHost = (
	url: string,
	network: Pick<StablecoinRegistryNetwork, "public_rpc_hosts">,
): boolean => {
	let hostname: string;
	try {
		hostname = trimTrailing(new URL(url).hostname.toLowerCase(), ".");
	} catch {
		return false;
	}
	return network.public_rpc_hosts.some(
		(blocked) => trimTrailing(blocked.toLowerCase(), ".") === hostname,
	);
};

export const validateEvmNetwork = (
	network: EvmRegistryNetwork,
	env: EnvSnapshot,
): VariableIssue[] => {
	const vars = evmNetworkVariables(network.slug);
	const issues: VariableIssue[] = [];
	const rawAddress = env[vars.address]?.trim() ?? "";
	if (rawAddress !== "" && !isValidConfiguredEvmAddress(rawAddress)) {
		issues.push(
			invalidVariable(vars.address, "STABLECOIN_RECEIVING_ADDRESS_INVALID"),
		);
	}
	const rawRpcUrls = env[vars.rpcUrls]?.trim() ?? "";
	if (rawRpcUrls !== "") {
		const parsed = parseRpcUrls(rawRpcUrls);
		if (!parsed.ok) {
			issues.push(invalidVariable(vars.rpcUrls, "STABLECOIN_RPC_URL_INVALID"));
		} else if (
			!network.testnet &&
			parsed.urls.some((url) => isPublicRpcHost(url, network))
		) {
			issues.push(invalidVariable(vars.rpcUrls, "STABLECOIN_RPC_URL_PUBLIC"));
		}
	}
	if (parseRefundSources(env[vars.refundSources] ?? "") === null) {
		issues.push(
			invalidVariable(vars.refundSources, "STABLECOIN_REFUND_SOURCES_INVALID"),
		);
	}
	return issues;
};

export interface EvmActiveNetworkConfig {
	readonly network: EvmRegistryNetwork;
	readonly receivingAccount: string;
	readonly rpcUrls: readonly string[];
	readonly assets: readonly StablecoinRegistryAsset[];
	readonly refundSources?: readonly string[];
}

export const parseActiveEvmNetworks = (
	env: EnvSnapshot,
	report: ProvidersReport,
): readonly EvmActiveNetworkConfig[] => {
	const provider = report.providers.find(
		(entry) => entry.adapterId === EVM_PROVIDER_ID,
	);
	if (provider === undefined || provider.status !== "active") return [];
	const active: EvmActiveNetworkConfig[] = [];
	for (const networkReport of provider.networks) {
		if (networkReport.state !== "active") continue;
		const network = EVM_NETWORKS.find((item) => item.id === networkReport.id);
		if (network === undefined) continue;
		const vars = evmNetworkVariables(network.slug);
		const receivingAccount = canonicalEvmAddress(env[vars.address] ?? "");
		const parsedUrls = parseRpcUrls(env[vars.rpcUrls] ?? "");
		if (receivingAccount === null || !parsedUrls.ok) continue;
		const selectedSymbols = new Set(networkReport.assets);
		const assets = network.assets.filter((asset) =>
			selectedSymbols.has(asset.symbol),
		);
		if (assets.length === 0) continue;
		active.push({
			network,
			receivingAccount,
			rpcUrls: parsedUrls.urls,
			assets,
			refundSources: parseRefundSources(env[vars.refundSources] ?? "") ?? [],
		});
	}
	return active;
};

export const parseWatchOnlyEvmNetworks = (
	env: EnvSnapshot,
	report: ProvidersReport,
	pins: Readonly<Record<string, string>> | undefined,
): readonly EvmActiveNetworkConfig[] => {
	if (pins === undefined) return [];
	const provider = report.providers.find(
		(entry) => entry.adapterId === EVM_PROVIDER_ID,
	);
	if (provider === undefined) return [];
	const watchOnly: EvmActiveNetworkConfig[] = [];
	for (const networkReport of provider.networks) {
		if (
			networkReport.state !== "account_pending" ||
			!networkReport.reasons.some(
				(reason) => reason.type === "receiving_account_changed",
			)
		) {
			continue;
		}
		const network = EVM_NETWORKS.find((item) => item.id === networkReport.id);
		if (network === undefined) continue;
		const pinKey = providerNetworkPinKey(EVM_PROVIDER_ID, network.id);
		const rawPin = Object.hasOwn(pins, pinKey)
			? pins[pinKey]
			: Object.hasOwn(pins, network.id)
				? pins[network.id]
				: undefined;
		if (rawPin === undefined) continue;
		const receivingAccount = canonicalEvmAddress(rawPin);
		const vars = evmNetworkVariables(network.slug);
		const parsedUrls = parseRpcUrls(env[vars.rpcUrls] ?? "");
		if (receivingAccount === null || !parsedUrls.ok) continue;
		const selectedSymbols = new Set(networkReport.assets);
		const assets = network.assets.filter((asset) =>
			selectedSymbols.has(asset.symbol),
		);
		if (assets.length === 0) continue;
		watchOnly.push({
			network,
			receivingAccount,
			rpcUrls: parsedUrls.urls,
			assets,
		});
	}
	return watchOnly;
};
