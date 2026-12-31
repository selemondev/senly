import {
	PaymentInstanceModeChangedError,
	ReceivingAccountChangedError,
	SenlyError,
} from "@senly/errors";
import { registerSecretValues } from "@senly/logger";
import {
	createProviderRegistry,
	type ProviderInspection as Inspection,
	inspectProviderCallbacks,
	type PaymentProvider,
	type Provider,
	type ProviderConnection,
	type ProviderRegistry,
	providerAccountKeys,
	providersByKey,
	type TransferProvider,
} from "@senly/provider";
import { getEnvVar, isDevelopment } from "@senly/std-env";

import { providerCallbackBase } from "@/core/plugins/tunnel/tunnel-url";
import type { RunningSenly } from "@/core/runtime/instance";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import { getBaseURL } from "@/core/utils/url";

import { accountsMatch, providerNetworkPinKey } from "./account-match";
import { type NetworkCheckRow, runNetworkChecks } from "./check";
import { invalidVariable } from "./reasons";
import { readStoredMode, readStoredPins } from "./stored";
import type {
	InstanceMode,
	NetworkReport,
	ProvidersReport,
	Reason,
} from "./types";

export type ConfiguredProviders = {
	providers: Readonly<Record<string, PaymentProvider>>;
	transfers: readonly TransferProvider[];
	mode: InstanceMode;
};

function validateProvider(definition: PaymentProvider | TransferProvider) {
	if (
		!definition ||
		Object(definition) !== definition ||
		("type" in definition
			? definition.type !== "transfer" ||
				!(definition.catalog instanceof Function)
			: definition.version !== 1) ||
		!(definition.inspect instanceof Function) ||
		!(definition.connect instanceof Function) ||
		!definition.config
	) {
		throw new SenlyError("Pass a configured payment provider to providers.");
	}
}

function capture<
	C extends Pick<ProviderConnection, "mode" | "readEnv">,
	A,
	I extends Inspection,
	Extra extends unknown[],
>(definition: Provider<C, A, I, Extra>) {
	const values = new Map<string, string | undefined>();
	const secrets = [];
	for (const field of Object.values(definition.config)) {
		const value = getEnvVar(field.name);
		values.set(field.name, value);
		if (field.secret) secrets.push(value);
	}
	registerSecretValues(secrets);
	const readEnv = (name: string) => values.get(name);
	return {
		inspect: (
			_env?: ProviderConnection["readEnv"],
			mode?: InstanceMode,
			...extra: Extra
		) => definition.inspect(readEnv, mode, ...extra),
		connect: (input: C) => definition.connect({ ...input, readEnv }),
	};
}

export function captureProviders({
	providers: registrations,
	mode,
	testClocks,
}: Pick<
	SenlyOptions,
	"providers" | "mode" | "testClocks"
>): ConfiguredProviders {
	if (registrations === undefined) {
		if (mode !== undefined)
			throw new SenlyError("Set providers when specifying a payment mode.");
		registrations = [];
	}
	if (
		!registrations ||
		Object(registrations) !== registrations ||
		(!Array.isArray(registrations) &&
			![Object.prototype, null].includes(Object.getPrototypeOf(registrations)))
	) {
		throw new SenlyError(
			"Pass an array of providers or an object keyed by registration name.",
		);
	}
	const providers = providersByKey(registrations);
	if (mode !== undefined && mode !== "test" && mode !== "live") {
		throw new SenlyError("Expected payment mode test or live.");
	}
	for (const key of Object.keys(providers)) {
		if (key.length > 50)
			throw new SenlyError(
				"Use a payment provider registration name of at most 50 characters.",
			);
	}
	const payments: Record<string, PaymentProvider> = Object.create(null);
	const transfers: TransferProvider[] = [];
	const ids = new Set<string>();
	for (const [key, definition] of Object.entries(providers)) {
		validateProvider(definition);
		if ("type" in definition) {
			if (key !== definition.id || definition.catalog().key !== key)
				throw new SenlyError(
					"Register the transfer provider with its own key: " + definition.id,
				);
			transfers.push(Object.freeze({ ...definition, ...capture(definition) }));
		} else {
			if (definition.testClockOnly) {
				if (testClocks !== true || mode === "live" || !isDevelopment())
					throw new SenlyError(
						"Enable test clocks in development with payment mode test to use a simulator.",
					);
				inspectProviderCallbacks({
					providers: { [key]: definition },
					mode: "test",
					baseURL: "",
				});
			}
			payments[key] = Object.freeze({ ...definition, ...capture(definition) });
		}
		const id = "type" in definition ? definition.catalog().adapterId : key;
		if (ids.has(id)) throw new SenlyError("Duplicate payment provider ID.");
		ids.add(id);
	}
	return {
		mode: mode ?? "test",
		providers: Object.freeze(payments),
		transfers: Object.freeze(transfers),
	};
}

export function changedAccount(
	registry: ProviderRegistry,
	report: ProvidersReport,
	pins: Readonly<Record<string, string>>,
) {
	for (const { registration, providerId, account } of registry.sources) {
		const provider = report.providers.find(
			(item) => item.adapterId === registration,
		);
		for (const { id } of provider?.networks ?? []) {
			for (const key of providerAccountKeys(registration, providerId)) {
				const pinned = pins[providerNetworkPinKey(key, id)];
				if (pinned !== undefined && !accountsMatch(pinned, account))
					return { provider: key, network: id };
			}
		}
	}
	return null;
}

export async function checkProviderState(ctx: PaymentContext) {
	const { configured, activation } = ctx.paymentRegistry;
	if (!configured || !activation || activation.mode === "none") return;
	const stored = await readStoredMode(ctx.internalAdapter);
	if (stored && stored !== activation.mode)
		throw new PaymentInstanceModeChangedError({
			stored,
			running: activation.mode,
		});
	const drift = changedAccount(
		configured,
		activation,
		await readStoredPins(ctx.internalAdapter),
	);
	if (drift) throw new ReceivingAccountChangedError(drift);
}

export type ProviderInspection = Pick<
	SenlyOptions,
	"providers" | "mode" | "basePath" | "testClocks"
> & {
	baseURL?: string | null;
	storedMode?: InstanceMode | null;
	plugins?: readonly { id: string }[];
};

export function inspectConfigured(options: ProviderInspection) {
	const input = captureProviders(options);

	const local =
		getBaseURL(options.baseURL ?? undefined, options.basePath) ?? "";
	const baseURL = providerCallbackBase(local, input.mode, options.plugins);
	const report = reportFor(input, options.storedMode ?? null, baseURL);
	return { input, baseURL, report };
}

export async function checkConfiguredNetworks(
	{ input, report, baseURL }: NonNullable<ReturnType<typeof inspectConfigured>>,
	timeoutMs: number,
	signal?: AbortSignal,
) {
	const networks: NetworkCheckRow[] = [];
	const active = report.providers.filter(
		(provider) => provider.status === "active",
	);
	if (!active.length) return { report, networks };
	const { invokeOnceWithSignal } =
		await import("../queue/workers/neutral-payment-jobs");
	const providers = Object.fromEntries(
		active
			.filter(({ key }) => Object.hasOwn(input.providers, key))
			.map(({ key }) => [key, input.providers[key]!]),
	);
	const registry = await createProviderRegistry({
		providers,
		mode: input.mode,
		baseURL,
	});
	try {
		for (const source of registry.sources) {
			const provider = active.find((p) => p.key === source.registration)!;
			for (const network of provider.networks) {
				const check = await invokeOnceWithSignal(
					timeoutMs,
					(s) =>
						registry.operations.health({ ...source, network: network.id }, s),
					signal,
				);
				networks.push({
					provider: provider.key,
					providerName: provider.name,
					network: network.id,
					networkName: network.name,
					outcome: check.ok ? check.value.status : "inconclusive",
					code: check.ok
						? (check.value.code ?? null)
						: check.timedOut
							? "timeout"
							: check.aborted
								? "aborted"
								: "failed",
					warnings: [],
				});
			}
		}
	} finally {
		await registry.shutdown();
	}
	networks.push(
		...(await runNetworkChecks({
			report,
			timeoutMs,
			signal,
			adapterFor: async (id) => {
				const transfer = input.transfers.find(
					(t) => t.catalog().adapterId === id,
				);
				return transfer ? transfer.connect({ mode: input.mode }) : null;
			},
		})),
	);
	return { report, networks };
}

function reportFor(
	input: ConfiguredProviders,
	storedMode: InstanceMode | null,
	baseURL: string,
	registry?: ProviderRegistry,
	pins?: Readonly<Record<string, string>>,
): ProvidersReport {
	const { mode } = input;
	const inspection = !registry
		? inspectProviderCallbacks({ ...input, baseURL })
		: undefined;
	const callbacks = registry?.callbacks ?? inspection?.callbacks ?? [];
	const currencies = new Set<string>();
	const providers: ProvidersReport["providers"][number][] = Object.entries(
		input.providers,
	).map(([registration, definition]) => {
		const reasons: Reason[] = [];
		if (!registry) {
			const inspectionResult = definition.inspect(undefined, mode);
			if (inspectionResult.invalid) reasons.push(...inspectionResult.invalid);
			for (const variable of inspectionResult.missing)
				reasons.push({ type: "missing_variable", variable });
			if (inspection?.httpsRequired.has(registration))
				reasons.push(invalidVariable("baseURL", "CALLBACK_URL_NOT_HTTPS"));
			if (!baseURL)
				reasons.push({ type: "missing_variable", variable: "SENLY_URL" });
			if (storedMode && storedMode !== mode)
				reasons.push({ type: "instance_mode_changed", stored: storedMode });
		}
		const state = definition.testClockOnly
			? "unset"
			: reasons.some((r) => r.type === "instance_mode_changed")
				? "mode_blocked"
				: reasons.some((r) => r.type === "invalid_variable")
					? "invalid"
					: reasons.length
						? "incomplete"
						: "active";
		const networks = new Map<string, NetworkReport>();
		const methods = registry?.methods[registration] ?? definition.methods;
		for (const [channel, method] of Object.entries(methods)) {
			const id = method.network ?? channel;
			for (const currency of method.currencies) currencies.add(currency);
			const assets = new Set(networks.get(id)?.assets);
			for (const symbol of method.asset ? [method.asset] : method.currencies)
				assets.add(symbol);
			networks.set(id, {
				id,
				slug: id,
				name: method.name,
				mode,
				assets: [...assets],
				state,
				ports: [
					...new Set<NetworkReport["ports"][number]>([
						...(networks.get(id)?.ports ?? []),
						method.flow === "PAYER_TRANSFER" ? "observe" : "collect",
						...(method.flow !== "PAYER_TRANSFER" &&
						method.refundable !== false &&
						registry?.refundSteps[registration]
							? ["refund" as const]
							: []),
					]),
				],
				reasons,
				warnings: [],
			});
		}
		const payouts = registry?.payoutSources.find(
			(source) => source.registration === registration,
		);
		if (payouts) {
			for (const currency of payouts.currencies) currencies.add(currency);
			const network = networks.values().next().value;
			if (network && networks.size === 1)
				network.ports = [...network.ports, "payout"];
		}
		return {
			key: registration,
			adapterId: registration,
			testClockOnly: definition.testClockOnly,
			callbacks: callbacks
				.filter((c) => c.registration === registration)
				.map(({ name, method, url }) => {
					const route = definition.callbacks[name];
					return route?.type === "event" && route.automatic
						? { name, method, url, automatic: true as const }
						: { name, method, url };
				}),
			name: definition.name,
			status: state === "active" ? ("active" as const) : ("inactive" as const),
			packages: (definition.peers ?? []).map(({ name, range }) => ({
				name,
				range,
				loaded: !!registry,
			})),
			networks: [...networks.values()],
		};
	});
	let x402: ProvidersReport["x402"] = {
		state: "unset",
		origin: null,
		reasons: [],
	};
	for (const definition of input.transfers) {
		const { report } = definition.inspect(undefined, storedMode ?? mode, pins);
		providers.push(...report.providers);
		for (const currency of report.currencies) currencies.add(currency);
		if (report.x402.state !== "unset") x402 = report.x402;
	}
	return {
		mode: providers.length ? input.mode : "none",
		storedMode,
		currencies: [...currencies].sort(),
		providers,
		x402,
	};
}

export function runtimePaymentProviders(input: ConfiguredProviders) {
	return Object.fromEntries(
		Object.entries(input.providers).filter(
			([, provider]) => !provider.testClockOnly,
		),
	);
}

export async function connectProviders(
	input: ConfiguredProviders,
	context: {
		baseURL: string;
		storedMode: InstanceMode | null;
		pins: Readonly<Record<string, string>> | undefined;
		store: Pick<
			InternalAdapter,
			"holdsPaymentsOffTestClock" | "stampPaymentInstanceMode"
		>;
		stamp: boolean;
		running: RunningSenly;
	},
) {
	const { mode } = input;
	const providers = runtimePaymentProviders(input);
	const { baseURL, store, running } = context;
	const nonempty =
		Object.keys(providers).length > 0 || input.transfers.length > 0;
	if (nonempty && !baseURL)
		throw new SenlyError(
			"Set baseURL or SENLY_URL before connecting payment providers.",
		);
	let stored = context.storedMode;
	if (nonempty && stored && stored !== mode)
		throw new PaymentInstanceModeChangedError({ stored, running: mode });
	const registry = await createProviderRegistry({ providers, mode, baseURL });
	running.own(registry.shutdown);
	for (const source of registry.sources) {
		if (
			source.registration.length > 50 ||
			source.providerId.length > 50 ||
			source.account.length > 128
		)
			throw new SenlyError(
				"The payment provider ID or account exceeds the storage limit.",
			);
		for (const [channel, method] of Object.entries(
			input.providers[source.registration]!.methods,
		)) {
			if ((method.network ?? channel).length > 64)
				throw new SenlyError("The payment network exceeds the storage limit.");
		}
	}
	const report = reportFor(input, stored, baseURL, registry, context.pins);
	const drift = changedAccount(registry, report, context.pins ?? {});
	if (drift) throw new ReceivingAccountChangedError(drift);
	if (
		nonempty &&
		context.stamp &&
		stored === null &&
		(await store.holdsPaymentsOffTestClock())
	) {
		stored = (await store.stampPaymentInstanceMode(mode)).mode;
		if (stored !== mode)
			throw new PaymentInstanceModeChangedError({ stored, running: mode });
	}
	return { registry, report: { ...report, storedMode: stored } };
}
