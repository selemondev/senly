import { trimTrailing } from "@senly/shared";

import type { EnvSnapshot, VariableIssue } from "../../configuration/catalog";
import { invalidVariable } from "../../configuration/issues";
import type { StablecoinRegistryNetwork } from "./registry";
import { defineNetworkSettings, type NetworkConfig } from "./settings";
export interface RpcNetworkVariables {
	readonly address: string;
	readonly rpcUrls: string;
	readonly assets: string;
	readonly refundSources: string;
}

export const rpcNetworkVariables = (slug: string): RpcNetworkVariables => {
	const networkName = slug.toUpperCase();
	return {
		address: `SENLY_${networkName}_ADDRESS`,
		rpcUrls: `SENLY_${networkName}_RPC_URLS`,
		assets: `SENLY_${networkName}_ASSETS`,
		refundSources: `SENLY_${networkName}_REFUND_SOURCES`,
	};
};

export type ParsedRpcUrls =
	| { readonly ok: true; readonly urls: readonly string[] }
	| { readonly ok: false };

export function parseSourceUrl(value: string) {
	if (!/^https?:\/\/[^/\\\s@?#]+/i.test(value) || /[\s\\]/.test(value))
		return null;
	const url = URL.parse(value);
	if (!url || url.username || url.password || !trimTrailing(url.hostname, "."))
		return null;
	url.hash = "";
	url.hostname = trimTrailing(url.hostname, ".");
	return url;
}

export const parseRpcUrls = (configuredUrls: string): ParsedRpcUrls => {
	const trimmed = configuredUrls.trim();
	if (trimmed === "") return { ok: false };
	const parts = trimmed.split(",").map((part) => part.trim());
	if (parts.some((part) => part === "")) return { ok: false };
	const urls: string[] = [];
	const normalizedUrls = new Set<string>();
	for (const part of parts) {
		const parsed = parseSourceUrl(part);
		if (!parsed) return { ok: false };
		const normalized = parsed.href;
		if (normalizedUrls.has(normalized)) {
			return { ok: false };
		}
		normalizedUrls.add(normalized);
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

export interface RpcNetworkConfig<
	Network extends StablecoinRegistryNetwork,
> extends NetworkConfig<Network> {
	readonly rpcUrls: readonly string[];
}
export function defineRpcNetworks<
	Network extends StablecoinRegistryNetwork,
>(options: {
	providerId: string;
	networks: readonly Network[];
	canonicalAccount(value: string): string | null;
	validAddress(value: string): boolean;
	refundSources?(value: string): readonly string[] | null;
}) {
	const {
		providerId,
		networks,
		canonicalAccount,
		validAddress,
		refundSources,
	} = options;
	function validate(network: Network, env: EnvSnapshot): VariableIssue[] {
		const variables = rpcNetworkVariables(network.slug);
		const issues: VariableIssue[] = [];
		const rawAddress = env[variables.address]?.trim() ?? "";
		if (rawAddress !== "" && !validAddress(rawAddress)) {
			issues.push(
				invalidVariable(
					variables.address,
					"STABLECOIN_RECEIVING_ADDRESS_INVALID",
				),
			);
		}
		const rawRpcUrls = env[variables.rpcUrls]?.trim() ?? "";
		if (rawRpcUrls !== "") {
			const parsed = parseRpcUrls(rawRpcUrls);
			if (!parsed.ok) {
				issues.push(
					invalidVariable(variables.rpcUrls, "STABLECOIN_RPC_URL_INVALID"),
				);
			} else if (
				!network.testnet &&
				parsed.urls.some((url) => isPublicRpcHost(url, network))
			) {
				issues.push(
					invalidVariable(variables.rpcUrls, "STABLECOIN_RPC_URL_PUBLIC"),
				);
			}
		}
		if (refundSources?.(env[variables.refundSources] ?? "") === null) {
			issues.push(
				invalidVariable(
					variables.refundSources,
					"STABLECOIN_REFUND_SOURCES_INVALID",
				),
			);
		}

		return issues;
	}
	const settings = defineNetworkSettings({
		providerId,
		networks,
		canonicalAccount,
		validate,
		required(slug) {
			const { address, rpcUrls } = rpcNetworkVariables(slug);
			return { address, connection: rpcUrls };
		},
		configure(config, env, access) {
			const variables = rpcNetworkVariables(config.network.slug);
			const endpoints = parseRpcUrls(env[variables.rpcUrls] ?? "");
			if (!endpoints.ok) return null;
			return {
				...config,
				rpcUrls: endpoints.urls,
				...(refundSources &&
					access === "active" && {
						refundSources:
							refundSources(env[variables.refundSources] ?? "") ?? [],
					}),
			};
		},
	});
	return { ...settings, validate };
}
