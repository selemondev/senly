import { OptionalPackageMissingError } from "@senly/errors";
import { stateOfPaymentInstanceMode } from "@senly/machines";
import { getEnvVar } from "@senly/std-env";

import type { InternalAdapter } from "@/core/types/context";
import { importOptionalPackage } from "@/core/utils/optional-package";
import { BASE_URL_VARIABLES } from "@/core/utils/url";

import { providerNetworkPinKey } from "./account-match";
import { activate, catalogVariableNames, peersToLoad } from "./activation";
import { PROVIDER_CATALOG } from "./catalog";
import type {
	Catalog,
	CatalogEntry,
	EnvSnapshot,
	InstanceMode,
	NetworkDirectory,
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
	for (const name of [
		...catalogVariableNames(catalog),
		...BASE_URL_VARIABLES,
	]) {
		const value = getEnvVar(name);
		if (value !== undefined) snapshot[name] = value;
	}
	return Object.freeze(snapshot);
};

export const readNetworkDirectory = (
	catalog: Catalog = PROVIDER_CATALOG,
): NetworkDirectory =>
	Object.freeze(
		catalog.flatMap((entry) =>
			entry.networks.map((network) =>
				Object.freeze({
					id: network.id,
					name: network.name,
					provider: entry.adapterId,
					explorerTxTemplate: network.explorerTxTemplate ?? null,
				}),
			),
		),
	);

let installed: EnvSnapshot | undefined;

export const providerEnvironment = (): EnvSnapshot =>
	installed ?? readProviderEnvironment();

export const installProviderEnvironment = (
	snapshot: EnvSnapshot,
): (() => void) => {
	installed = snapshot;
	return () => {
		if (installed === snapshot) installed = undefined;
	};
};

export const isDevelopmentEnvironment = (env: EnvSnapshot): boolean =>
	env.NODE_ENV === "development" || env.NODE_ENV === "dev";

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
				errorClass:
					error instanceof Error
						? error.constructor.name || "Error"
						: Object.prototype.toString.call(error).slice(8, -1).toLowerCase(),
			};
		}
	}
	return { kind: "loaded" };
};

export const loadProviders = async (input: {
	env: EnvSnapshot;
	baseURL: string | null;
	storedMode: InstanceMode | null;
	pins?: Readonly<Record<string, string>> | undefined;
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
	return activate({ ...base, peers, pins: input.pins ?? NO_PINS });
};

export const readStoredPins = async (
	store: Pick<InternalAdapter, "listProviderNetworkAccounts">,
): Promise<Readonly<Record<string, string>>> => {
	const pins: Record<string, string> = Object.create(null);
	for (const row of await store.listProviderNetworkAccounts()) {
		pins[providerNetworkPinKey(row.provider, row.network)] = row.account;
	}
	return Object.freeze(pins);
};

export const readStoredMode = async (
	store: Pick<InternalAdapter, "findPaymentInstanceState">,
): Promise<InstanceMode | null> => {
	const state = stateOfPaymentInstanceMode(
		await store.findPaymentInstanceState(),
	);
	return state === "unset" ? null : state;
};

export const stampModeOnFirstFullStart = async (
	store: Pick<
		InternalAdapter,
		"stampPaymentInstanceMode" | "holdsPaymentsOffTestClock"
	>,
	input: Parameters<typeof loadProviders>[0],
	report: ProvidersReport,
): Promise<ProvidersReport> => {
	if (report.storedMode !== null || report.mode === "none") return report;
	if (!(await store.holdsPaymentsOffTestClock())) return report;
	const stored = await store.stampPaymentInstanceMode(report.mode);
	return loadProviders({ ...input, storedMode: stored.mode });
};

export const providerRanOnInstance = async (
	store: Pick<InternalAdapter, "holdsProviderRecords">,
	report: ProvidersReport,
	providerId: string,
): Promise<boolean> =>
	report.storedMode !== null || (await store.holdsProviderRecords(providerId));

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
