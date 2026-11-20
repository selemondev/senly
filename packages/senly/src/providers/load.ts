import { OptionalPackageMissingError } from "@senly/errors";
import { getEnvVar } from "@senly/std-env";

import { importOptionalPackage } from "@/core/utils/optional-package";

import { activate, catalogVariableNames, peersToLoad } from "./activation";
import { PROVIDER_CATALOG } from "./catalog";
import type {
	Catalog,
	CatalogEntry,
	EnvSnapshot,
	InstanceMode,
	PeerResult,
	ProvidersReport,
} from "./types";

const NO_PINS: Readonly<Record<string, string>> = Object.freeze(
	Object.create(null),
);

export const readProviderEnvironment = (
	catalog: Catalog = PROVIDER_CATALOG,
): EnvSnapshot => {
	const snapshot: Record<string, string> = Object.create(null);
	for (const name of catalogVariableNames(catalog)) {
		const value = getEnvVar(name);
		if (typeof value === "string") snapshot[name] = value;
	}
	return Object.freeze(snapshot);
};

const loadPeers = async (entry: CatalogEntry): Promise<PeerResult> => {
	for (const peer of entry.peers) {
		try {
			await importOptionalPackage(peer.name, peer.purpose, peer.load);
		} catch (error) {
			if (error instanceof OptionalPackageMissingError) {
				return {
					kind: "missing_package",
					package: peer.name,
					install: { ...error.installCommands },
				};
			}
			return {
				kind: "package_load_failed",
				package: peer.name,
				message: error instanceof Error ? error.message : String(error),
			};
		}
	}
	return { kind: "loaded" };
};

export const loadProviders = async (input: {
	env: EnvSnapshot;
	baseURL: string | null;
	storedMode: InstanceMode | null;
	catalog?: Catalog;
}): Promise<ProvidersReport> => {
	const catalog = input.catalog ?? PROVIDER_CATALOG;
	const base = {
		catalog,
		env: input.env,
		baseURL: input.baseURL,
		storedMode: input.storedMode,
	};
	const keys = peersToLoad(base);
	const peers: Record<string, PeerResult> = Object.create(null);
	for (const entry of catalog) {
		if (keys.includes(entry.key)) peers[entry.key] = await loadPeers(entry);
	}
	return activate({ ...base, peers, pins: NO_PINS });
};

/** Reports which payment providers the current environment activates, without starting an instance; holds variable names, never their values. */
export const inspectProviders = (
	options: {
		storedMode?: InstanceMode | null;
		baseURL?: string | null;
	} = {},
): Promise<ProvidersReport> =>
	loadProviders({
		env: readProviderEnvironment(),
		baseURL: options.baseURL ?? null,
		storedMode: options.storedMode ?? null,
	});
