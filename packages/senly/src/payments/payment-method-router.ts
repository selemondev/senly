import { ApiError, SenlyError } from "@senly/errors";
import { SENLY_BASE_ERROR_CODES } from "@senly/errors/base-error-codes";
import { type Currency, currencyExponent } from "@senly/shared";

import { ConfiguredPrompt } from "./configured-prompt";
import {
	type AttemptFlow,
	type InboundRoute,
	networkCurrency,
	type PaymentProviderAdapter,
	type ProviderAsset,
	type ProviderNetwork,
	type ProviderPayer,
} from "./contract";
import {
	assetMinorMinimum,
	assetMinorStep,
	defaultAmountStep,
} from "./money-scale";

export type PaymentSelection = {
	type: ProviderNetwork["methodType"];
	network: string;
	asset: string | null;
	payer: string | null;
	channel: "checkout" | "x402";
	payWithReference?: boolean;
};

export type PaymentRoute = {
	readonly adapter: PaymentProviderAdapter;
	readonly provider: string;
	readonly network: ProviderNetwork;
	readonly asset: ProviderAsset;
	readonly flow: Exclude<AttemptFlow, "UNSOLICITED">;
	readonly payer: string | null;
	readonly simulated: boolean;
};

export type PaymentOption = {
	readonly type: ProviderNetwork["methodType"];
	readonly provider: string;
	readonly network: string;
	readonly name: string;
	readonly asset: string;
	readonly symbol: string;
	readonly decimals: number;
	readonly currency: string;
	readonly payer: ProviderPayer["type"];
	readonly flow: Exclude<AttemptFlow, "UNSOLICITED">;
};

export type PaymentScope = {
	currency: string;
	alternateCurrencies: readonly string[];
	testClock: boolean;
};

export type AmountRules = { readonly step: number };

export type ProviderAmountRules = {
	readonly step: number;
	readonly min: number;
	readonly max: number | null;
};

export type NetworkOwner = {
	readonly adapter: PaymentProviderAdapter;
	readonly network: ProviderNetwork;
};

export type InboundOwner = {
	readonly adapter: PaymentProviderAdapter;
	readonly route: string;
	readonly currency: Currency;
};

export interface PaymentMethodRouter {
	options(scope: PaymentScope): readonly PaymentOption[];
	route(
		selection: PaymentSelection,
		intent: { currency: string; testClock: boolean },
	): PaymentRoute;
	amountRules(currency: string, scope?: { testClock: boolean }): AmountRules;
	amountRulesForProvider(
		provider: string,
		currency: string,
		scope?: { testClock: boolean },
	): ProviderAmountRules | null;
	byNetwork(
		network: string,
		scope?: { testClock?: boolean },
	): NetworkOwner | null;
	storedPayer(
		network: string,
		payer: { type: ProviderPayer["type"]; value: string },
	): string;
	byInboundPath(
		method: string,
		path: string,
		scope?: { testClock: boolean },
	): InboundOwner | null;
	byStream(provider: string, stream: string): PaymentProviderAdapter | null;
}

export type RouterMembers = {
	live: readonly PaymentProviderAdapter[];
	twins: readonly PaymentProviderAdapter[];
	retired?: readonly PaymentProviderAdapter[];
	watchOnly?: readonly PaymentProviderAdapter[];
};

type Selectable = {
	adapter: PaymentProviderAdapter;
	network: ProviderNetwork;
	asset: ProviderAsset;
	simulated: boolean;
	option: PaymentOption;
};

const selectionKey = (
	type: string,
	network: string,
	asset: string | null,
): string => `${type}\u0000${network}\u0000${asset ?? ""}`;

const inboundKey = (method: string, path: string): string =>
	`${method.toUpperCase()} ${path}`;

const streamKey = (provider: string, stream: string): string =>
	`${provider}\u0000${stream}`;

export const inboundRouteCurrency = (
	adapter: PaymentProviderAdapter,
	route: Pick<InboundRoute, "network">,
): Currency | null =>
	networkCurrency(
		adapter.describe().networks.find(({ id }) => id === route.network),
	);

const optionOf = (
	adapter: PaymentProviderAdapter,
	network: ProviderNetwork,
	asset: ProviderAsset,
): PaymentOption =>
	Object.freeze({
		type: network.methodType,
		provider: adapter.id,
		network: network.id,
		name: network.name,
		asset: asset.id,
		symbol: asset.symbol,
		decimals: asset.decimals,
		currency: asset.unit,
		payer: network.payer.type,
		flow: network.flow,
	});

const selectables = (
	adapters: readonly PaymentProviderAdapter[],
	simulated: boolean,
): Selectable[] =>
	adapters.flatMap((adapter) =>
		adapter.describe().networks.flatMap((network) =>
			network.assets.map((asset) => ({
				adapter,
				network,
				asset,
				simulated,
				option: optionOf(adapter, network, asset),
			})),
		),
	);

const selectionTable = (
	entries: readonly Selectable[],
): ReadonlyMap<string, Selectable> => {
	const table = new Map<string, Selectable>();
	const assetCount = new Map<string, number>();
	for (const entry of entries) {
		const key = selectionKey(entry.network.methodType, entry.network.id, null);
		assetCount.set(key, (assetCount.get(key) ?? 0) + 1);
	}
	for (const entry of entries) {
		const { methodType, id } = entry.network;
		table.set(selectionKey(methodType, id, entry.asset.id), entry);
		if (!table.has(selectionKey(methodType, id, entry.asset.symbol))) {
			table.set(selectionKey(methodType, id, entry.asset.symbol), entry);
		}
		if (assetCount.get(selectionKey(methodType, id, null)) === 1) {
			table.set(selectionKey(methodType, id, null), entry);
		}
	}
	return table;
};

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

const minorMax = (asset: ProviderAsset): number | null => {
	if (asset.max === null) return null;
	const digits = asset.decimals - currencyExponent(asset.unit);
	const max =
		digits >= 0
			? asset.max / 10n ** BigInt(digits)
			: asset.max * 10n ** BigInt(-digits);
	return Number(max);
};

const providerCurrencyKey = (provider: string, currency: string): string =>
	`${provider}\u0000${currency}`;

const inactive = (selection: PaymentSelection): ApiError =>
	new ApiError(
		SENLY_BASE_ERROR_CODES.PAYMENT_METHOD_INACTIVE.message,
		"PAYMENT_METHOD_INACTIVE",
		400,
		{
			selection: {
				type: selection.type,
				network: selection.network,
				asset: selection.asset,
			},
		},
	);

const payerInvalid = (network: ProviderNetwork): ApiError =>
	new ApiError(
		network.payer.type === "phone"
			? `${network.name} needs the payer's phone number with its country code.`
			: `${network.name} needs a valid wallet address for the payer.`,
		"PAYMENT_PAYER_INVALID",
		400,
		{ param: "payer", network: network.id, payer_type: network.payer.type },
	);

const notForIntent = (asset: ProviderAsset, currency: string): ApiError =>
	new ApiError(
		`${asset.symbol} is counted in ${asset.unit} and cannot pay an amount in ${currency}.`,
		"PAYMENT_METHOD_NOT_SUPPORTED_FOR_INVOICE",
		400,
		{ currency, asset_unit: asset.unit },
	);

const normalizePayer = (
	adapter: PaymentProviderAdapter,
	network: string,
	value: string,
) => {
	const port = adapter instanceof ConfiguredPrompt ? adapter : adapter.collect;
	return port ? port.normalizePayer(network, value) : value;
};

const requireValidPayer = (
	adapter: PaymentProviderAdapter,
	network: ProviderNetwork,
	payer: string | null,
): string | null => {
	if (payer === null) {
		if (network.payer.type === "phone") throw payerInvalid(network);
		return null;
	}
	const normalized = normalizePayer(adapter, network.id, payer);
	if (normalized === null) throw payerInvalid(network);
	return normalized;
};

function amountTables(
	active: readonly Selectable[],
	retiredSelectables: readonly Selectable[] = [],
) {
	const steps = new Map<string, number>();
	for (const { asset } of active) {
		const step = assetMinorStep(asset);
		const known = steps.get(asset.unit);
		steps.set(asset.unit, known === undefined ? step : gcd(known, step));
	}

	const providerRules = new Map<string, ProviderAmountRules>();

	for (const { adapter, asset } of [...retiredSelectables, ...active]) {
		const key = providerCurrencyKey(adapter.id, asset.unit);
		const next: ProviderAmountRules = Object.freeze({
			step: assetMinorStep(asset),
			min: assetMinorMinimum(asset),
			max: minorMax(asset),
		});
		const known = providerRules.get(key);
		providerRules.set(
			key,
			known === undefined
				? next
				: Object.freeze({
						step: gcd(known.step, next.step),
						min: Math.min(known.min, next.min),
						max:
							known.max === null || next.max === null
								? null
								: Math.max(known.max, next.max),
					}),
		);
	}

	return { steps, providerRules };
}

export const createPaymentMethodRouter = (
	members: RouterMembers,
	amountStep: (currency: string) => number = defaultAmountStep,
): PaymentMethodRouter => {
	const liveIds = new Set(members.live.map(({ id }) => id));
	const live = selectables(members.live, false);
	const clockEntries = selectables(members.twins, true);
	const liveSelections = selectionTable(live);
	const testClockSelections = selectionTable(clockEntries);
	const liveOptions = Object.freeze(live.map(({ option }) => option));
	const testClockOptions = Object.freeze(
		clockEntries.map(({ option }) => option),
	);

	const networks = new Map<string, NetworkOwner>();
	const testClockNetworks = new Map<string, NetworkOwner>();
	const streams = new Map<string, PaymentProviderAdapter>();
	for (const adapter of members.live) {
		for (const network of adapter.describe().networks) {
			const owner = Object.freeze({ adapter, network });
			networks.set(network.id, owner);
		}
		for (const stream of adapter.observe?.streams() ?? []) {
			streams.set(streamKey(adapter.id, stream.id), adapter);
		}
	}
	for (const adapter of members.watchOnly ?? []) {
		for (const stream of adapter.observe?.streams() ?? []) {
			if (!streams.has(streamKey(adapter.id, stream.id))) {
				streams.set(streamKey(adapter.id, stream.id), adapter);
			}
		}
	}
	for (const adapter of members.twins) {
		for (const network of adapter.describe().networks) {
			if (!testClockNetworks.has(network.id)) {
				testClockNetworks.set(network.id, Object.freeze({ adapter, network }));
			}
		}
	}
	const inboundTable = (adapters: readonly PaymentProviderAdapter[]) =>
		new Map(
			adapters.flatMap((adapter) =>
				Object.entries(adapter.inbound?.routes ?? {}).map(([name, route]) => {
					const currency = inboundRouteCurrency(adapter, route);
					if (currency === null) {
						throw new SenlyError(
							`Inbound route ${route.method} ${route.path} of ${adapter.id} names network ${route.network}, whose assets do not share one currency from the currency table.`,
						);
					}
					return [
						inboundKey(route.method, route.path),
						Object.freeze({ adapter, route: name, currency }),
					] as const;
				}),
			),
		);
	const retired = (members.retired ?? []).filter(({ id }) => !liveIds.has(id));
	const liveInbound = inboundTable([...retired, ...members.live]);
	const testClockInbound = inboundTable(members.twins);
	const payerNetworks = new Map([...testClockNetworks, ...networks]);
	for (const adapter of retired) {
		for (const network of adapter.describe().networks) {
			if (!payerNetworks.has(network.id)) {
				payerNetworks.set(network.id, Object.freeze({ adapter, network }));
			}
		}
	}

	const liveRules = amountTables(live, selectables(retired, false));
	const clockRules = amountTables(clockEntries);

	return Object.freeze({
		options: (scope: PaymentScope) => {
			const currencies = new Set([
				scope.currency,
				...scope.alternateCurrencies,
			]);
			return Object.freeze(
				(scope.testClock ? testClockOptions : liveOptions).filter((option) =>
					currencies.has(option.currency),
				),
			);
		},
		route: (
			selection: PaymentSelection,
			intent: { currency: string; testClock: boolean },
		): PaymentRoute => {
			const selections = intent.testClock
				? testClockSelections
				: liveSelections;
			let found = selections.get(
				selectionKey(selection.type, selection.network, selection.asset),
			);
			if (
				!found &&
				selection.type === "mobile_money" &&
				selection.asset === null
			) {
				const [match, other] = (intent.testClock ? clockEntries : live).filter(
					({ network, asset }) =>
						network.methodType === selection.type &&
						network.id === selection.network &&
						network.flow === "PUSH_PROMPT" &&
						asset.unit === intent.currency,
				);
				if (!other) found = match;
			}
			if (!found) throw inactive(selection);
			const byReference =
				selection.payWithReference === true &&
				selection.payer === null &&
				found.network.flow === "PUSH_PROMPT" &&
				found.network.payWithReference !== undefined;
			const payer = byReference
				? null
				: requireValidPayer(found.adapter, found.network, selection.payer);
			if (found.asset.unit !== intent.currency) {
				throw notForIntent(found.asset, intent.currency);
			}
			return Object.freeze({
				adapter: found.adapter,
				provider: found.adapter.id,
				network: found.network,
				asset: found.asset,
				flow: byReference ? "PAYER_TRANSFER" : found.network.flow,
				payer,
				simulated: found.simulated,
			});
		},
		amountRules: (
			currency: string,
			scope?: { testClock: boolean },
		): AmountRules =>
			Object.freeze({
				step: scope?.testClock
					? (clockRules.steps.get(currency) ?? defaultAmountStep(currency))
					: (liveRules.steps.get(currency) ?? amountStep(currency)),
			}),
		amountRulesForProvider: (
			provider: string,
			currency: string,
			scope?: { testClock: boolean },
		): ProviderAmountRules | null =>
			(scope?.testClock ? clockRules : liveRules).providerRules.get(
				providerCurrencyKey(provider, currency),
			) ?? null,
		byNetwork: (network: string, scope?: { testClock?: boolean }) =>
			(scope?.testClock ? testClockNetworks : networks).get(network) ?? null,
		storedPayer: (
			network: string,
			payer: { type: ProviderPayer["type"]; value: string },
		) => {
			const owner = payerNetworks.get(network);
			return owner?.network.payer.type === payer.type
				? (normalizePayer(owner.adapter, network, payer.value) ?? payer.value)
				: payer.value;
		},
		byInboundPath: (
			method: string,
			path: string,
			scope: { testClock: boolean } = { testClock: false },
		) =>
			(scope.testClock ? testClockInbound : liveInbound).get(
				inboundKey(method, path),
			) ?? null,
		byStream: (provider: string, stream: string) =>
			streams.get(streamKey(provider, stream)) ?? null,
	});
};
