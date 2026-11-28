import { invalidVariable } from "@/core/providers/reasons";
import type { EnvSnapshot, VariableIssue } from "@/core/providers/types";

import { canonicalTronAddress } from "./address";
import type { TronFamilySource } from "./family";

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
