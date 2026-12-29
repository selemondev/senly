import { trimTrailing } from "@senly/shared";

import type { EnvSnapshot, VariableIssue } from "../../configuration/catalog";
import { invalidVariable } from "../../configuration/issues";
import {
	STABLECOIN_SYMBOLS,
	TRON_NETWORKS,
	type TronRegistryNetwork,
} from "../networks/registry";
import { parseSourceUrl } from "../networks/rpc";
import {
	defineNetworkSettings,
	type NetworkConfig,
} from "../networks/settings";
import { canonicalAddress } from "./address";
import type { FamilySource } from "./family";

export interface ActiveNetworkConfig extends NetworkConfig<TronRegistryNetwork> {
	readonly sources: readonly FamilySource[];
}

export const PROVIDER_ID = "TRON" as const;

export interface NetworkVariables {
	readonly address: string;
	readonly apiKey: string;
	readonly apiUrl: string;
	readonly verifyUrl: string;
	readonly assets: string;
}

export const networkVariables = (slug: string): NetworkVariables => {
	const networkName = slug.toUpperCase();
	return {
		address: `SENLY_${networkName}_ADDRESS`,
		apiKey: `SENLY_${networkName}_API_KEY`,
		apiUrl: `SENLY_${networkName}_API_URL`,
		verifyUrl: `SENLY_${networkName}_VERIFY_URL`,
		assets: `SENLY_${networkName}_ASSETS`,
	};
};

function sourceHref(configuredUrl: string) {
	const url = parseSourceUrl(configuredUrl);
	if (!url || configuredUrl.includes("?") || configuredUrl.includes("#"))
		return null;
	return trimTrailing(url.href, "/");
}

export const validApiKey = (value: string) => /^[\x21-\x7e]+$/.test(value);

export const validateNetwork = (
	network: { readonly slug: string; readonly api_url: string },
	env: EnvSnapshot,
): VariableIssue[] => {
	const variables = networkVariables(network.slug);
	const issues: VariableIssue[] = [];
	const apiKey = env[variables.apiKey]?.trim();
	if (apiKey && !validApiKey(apiKey))
		issues.push(
			invalidVariable(variables.apiKey, "STABLECOIN_API_KEY_INVALID"),
		);
	const rawAddress = env[variables.address]?.trim() ?? "";
	if (rawAddress !== "" && canonicalAddress(rawAddress) === null) {
		issues.push(
			invalidVariable(
				variables.address,
				"STABLECOIN_RECEIVING_ADDRESS_INVALID",
			),
		);
	}
	const apiUrl = env[variables.apiUrl]?.trim() ?? "";
	const apiHref = sourceHref(apiUrl || network.api_url);
	if (apiUrl !== "" && apiHref === null) {
		issues.push(
			invalidVariable(variables.apiUrl, "STABLECOIN_RPC_URL_INVALID"),
		);
	}
	const verifyUrl = env[variables.verifyUrl]?.trim() ?? "";
	const verifyHref = sourceHref(verifyUrl);
	if (verifyUrl !== "" && (verifyHref === null || verifyHref === apiHref)) {
		issues.push(
			invalidVariable(variables.verifyUrl, "STABLECOIN_RPC_URL_INVALID"),
		);
	}
	return issues;
};

export const getSources = (
	network: { readonly slug: string; readonly api_url: string },
	env: EnvSnapshot,
): readonly FamilySource[] => {
	const variables = networkVariables(network.slug);
	const apiKey = env[variables.apiKey]?.trim() ?? "";
	const apiUrl = env[variables.apiUrl]?.trim() || network.api_url;
	const verifyUrl = env[variables.verifyUrl]?.trim() ?? "";
	const sources: FamilySource[] = [
		{ url: apiUrl, apiKey: apiKey === "" ? null : apiKey },
	];
	if (verifyUrl !== "") sources.push({ url: verifyUrl, apiKey: null });
	return sources;
};

export const settings = defineNetworkSettings<
	TronRegistryNetwork,
	ActiveNetworkConfig
>({
	providerId: PROVIDER_ID,
	networks: TRON_NETWORKS,
	canonicalAccount: canonicalAddress,
	validate: validateNetwork,
	unissuedAssetSymbols: STABLECOIN_SYMBOLS,
	required(slug) {
		const { address, apiKey } = networkVariables(slug);
		return { address, connection: apiKey };
	},
	configure(config, env) {
		return { ...config, sources: getSources(config.network, env) };
	},
});
