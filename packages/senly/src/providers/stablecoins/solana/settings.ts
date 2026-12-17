import { providerNetworkPinKey } from "@/core/providers/account-match";
import { invalidVariable } from "@/core/providers/reasons";
import type {
	EnvSnapshot,
	ProvidersReport,
	VariableIssue,
} from "@/core/providers/types";

import {
	evmNetworkVariables,
	isPublicRpcHost,
	parseRpcUrls,
} from "../evm/settings";
import { SOLANA_NETWORKS, type SolanaRegistryNetwork } from "../registry";
import { canonicalSolanaAddress } from "./address";
import type { SolanaActiveNetworkConfig } from "./index";

export const SOLANA_PROVIDER_ID = "SOLANA" as const;

export const solanaNetworkVariables = evmNetworkVariables;

export const validateSolanaNetwork = (
	network: SolanaRegistryNetwork,
	env: EnvSnapshot,
): VariableIssue[] => {
	const vars = solanaNetworkVariables(network.slug);
	const issues: VariableIssue[] = [];
	const rawAddress = env[vars.address]?.trim() ?? "";
	if (rawAddress !== "" && canonicalSolanaAddress(rawAddress) === null) {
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
	return issues;
};

export const parseActiveSolanaNetworks = (
	env: EnvSnapshot,
	report: ProvidersReport,
): readonly SolanaActiveNetworkConfig[] => {
	const provider = report.providers.find(
		(entry) => entry.adapterId === SOLANA_PROVIDER_ID,
	);
	if (provider === undefined || provider.status !== "active") return [];
	const active: SolanaActiveNetworkConfig[] = [];
	for (const networkReport of provider.networks) {
		if (networkReport.state !== "active") continue;
		const network = SOLANA_NETWORKS.find(
			(item) => item.id === networkReport.id,
		);
		if (network === undefined) continue;
		const vars = solanaNetworkVariables(network.slug);
		const receivingAccount = canonicalSolanaAddress(env[vars.address] ?? "");
		const parsedUrls = parseRpcUrls(env[vars.rpcUrls] ?? "");
		if (receivingAccount === null || !parsedUrls.ok) continue;
		const selected = new Set(networkReport.assets);
		const assets = network.assets.filter((asset) => selected.has(asset.symbol));
		if (assets.length === 0) continue;
		active.push({
			network,
			receivingAccount,
			rpcUrls: parsedUrls.urls,
			assets,
		});
	}
	return active;
};

export const parseWatchOnlySolanaNetworks = (
	env: EnvSnapshot,
	report: ProvidersReport,
	pins: Readonly<Record<string, string>> | undefined,
): readonly SolanaActiveNetworkConfig[] => {
	if (pins === undefined) return [];
	const provider = report.providers.find(
		(entry) => entry.adapterId === SOLANA_PROVIDER_ID,
	);
	if (provider === undefined) return [];
	const watchOnly: SolanaActiveNetworkConfig[] = [];
	for (const networkReport of provider.networks) {
		if (
			networkReport.state !== "account_pending" ||
			!networkReport.reasons.some(
				(reason) => reason.kind === "receiving_account_changed",
			)
		) {
			continue;
		}
		const network = SOLANA_NETWORKS.find(
			(item) => item.id === networkReport.id,
		);
		if (network === undefined) continue;
		const pinKey = providerNetworkPinKey(SOLANA_PROVIDER_ID, network.id);
		const rawPin = Object.hasOwn(pins, pinKey)
			? pins[pinKey]
			: Object.hasOwn(pins, network.id)
				? pins[network.id]
				: undefined;
		if (rawPin === undefined) continue;
		const receivingAccount = canonicalSolanaAddress(rawPin);
		const vars = solanaNetworkVariables(network.slug);
		const parsedUrls = parseRpcUrls(env[vars.rpcUrls] ?? "");
		if (receivingAccount === null || !parsedUrls.ok) continue;
		const selected = new Set(networkReport.assets);
		const assets = network.assets.filter((asset) => selected.has(asset.symbol));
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
