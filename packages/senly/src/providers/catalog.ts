import { ApiError } from "@senly/errors";
import type { ProviderRegistry as ConnectedRegistry } from "@senly/provider";
import * as z from "zod";

import { networkVariables } from "./activation";
import type { ConfiguredProviders } from "./configured";
import { providerScope } from "./scope";
import type { Catalog, ProviderDescription } from "./types";
export const RESERVED_PROVIDER_SLUGS: readonly string[] = [
	"URL",
	"TUNNEL",
	"TELEMETRY",
	"STUDIO",
	"RUNTIME",
	"RELAY",
	"VERSION",
	"INTROSPECT",
	"WEBHOOK",
	"INTAKE",
	"X402",
	"STABLECOIN",
	"WALLETCONNECT",
	"FX",
];

const emptyCatalog: Catalog = Object.freeze([]);
export function currentCatalog(): Catalog {
	return providerScope.getStore()?.catalog ?? emptyCatalog;
}

export function catalogProviderOrUndefined(
	provider: string,
	catalog = currentCatalog(),
) {
	return catalog.some((entry) => entry.adapterId === provider)
		? provider
		: undefined;
}

export function buildProviderCatalog(
	{ providers, transfers, mode }: ConfiguredProviders,
	activeMethods?: ConnectedRegistry["methods"],
) {
	const entries: Catalog = Object.entries(providers).map(
		([key, definition]) => ({
			key,
			name: definition.name,
			adapterId: key,
			peers: [],
			browserTransports: [],
			variables: Object.values(definition.config).map(({ name, secret }) => ({
				name,
				secret,
			})),
			networks: Object.entries(
				activeMethods ? (activeMethods[key] ?? {}) : definition.methods,
			).map(([channel, method]) => ({
				id: method.network ?? channel,
				slug: method.network ?? channel,
				normalizePhone: method.normalizePhone,
				name: method.name,
				flow:
					method.flow === "PUSH_PROMPT" || method.flow === "PAYER_TRANSFER"
						? method.flow
						: undefined,
				assets: method.currencies.map((unit) => ({
					symbol: method.asset ?? unit,
					unit,
				})),
				assetSelection: false,
				receivingAccountVariable: null,
				mode: () => mode,
				required: {
					name: channel,
					port: "collect",
					warnWhenUnset: false,
					requirements: [],
				},
				optional: [],
				validate: () => [],
			})),
		}),
	);
	return Object.freeze([...entries, ...transfers.map((t) => t.catalog())]);
}

export interface LoadedPeerModule {
	readonly __loadedPeerModule?: never;
}

const peerModuleSchema = z.looseObject({});

export const loadCatalogPeer = async (
	providerKey: string,
	catalog: Catalog = currentCatalog(),
	peerName?: string,
): Promise<LoadedPeerModule | null> => {
	const entry = catalog.find((candidate) => candidate.key === providerKey);
	const peer =
		peerName === undefined
			? entry?.peers[0]
			: entry?.peers.find((candidate) => candidate.name === peerName);
	if (peer === undefined) return null;
	const parsed = peerModuleSchema.safeParse(await peer.load());
	// SAFETY: peerModuleSchema verified the loaded ESM namespace is a non-null object.
	return parsed.success ? (parsed.data as LoadedPeerModule) : null;
};

export function promptProvider(currency?: string, catalog = currentCatalog()) {
	const entries = catalog.filter((entry) =>
		entry.networks.some(
			(network) =>
				network.flow === "PUSH_PROMPT" &&
				(!currency || network.assets.some((asset) => asset.unit === currency)),
		),
	);
	if (entries.length !== 1 || !entries[0])
		throw new ApiError(
			"A phone payment requires one available provider for this currency.",
			"PAYMENT_METHOD_INACTIVE",
			409,
		);
	return entries[0].adapterId;
}
export const currencySupportsPushPrompt = (
	currency: string,
	catalog: Catalog = currentCatalog(),
): boolean =>
	catalog.some((entry) =>
		entry.networks.some(
			(network) =>
				network.flow === "PUSH_PROMPT" &&
				network.assets.some((asset) => asset.unit === currency),
		),
	);

export const describeProviders = (
	catalog: Catalog = currentCatalog(),
): readonly ProviderDescription[] =>
	catalog.map((entry) => ({
		key: entry.key,
		name: entry.name,
		adapterId: entry.adapterId,
		browserTransports: [...entry.browserTransports],
		variables: entry.variables.map(({ name, secret, summary }) =>
			summary === undefined ? { name, secret } : { name, secret, summary },
		),
		packages: entry.peers.map(({ name, range }) => ({ name, range })),
		networks: entry.networks.map((network) => {
			const described: ProviderDescription["networks"][number] = {
				id: network.id,
				slug: network.slug,
				name: network.name,
				receivingAccountVariable: network.receivingAccountVariable,
				assets: network.assets.map(({ symbol, unit }) => ({ symbol, unit })),
				variables: [...new Set(networkVariables(network))],
			};
			if (network.local === true) described.local = true;
			return described;
		}),
	}));
