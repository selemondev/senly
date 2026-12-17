import {
	ApiError,
	paymentMethodInactiveGuidance,
	SenlyError,
} from "@senly/errors";
import { SENLY_BASE_ERROR_CODES } from "@senly/errors/base-error-codes";
import type { Currency } from "@senly/shared";

import {
	createProviderCalls,
	type ProviderCallOptions,
	type ProviderCalls,
} from "@/core/circuit-breaker/provider-call-policy";
import { PROVIDER_CATALOG } from "@/core/providers/catalog";
import type {
	ProviderReport,
	ProvidersReport,
	Reason,
} from "@/core/providers/types";

import type {
	InboundRoute,
	PaymentProviderAdapter,
	ProviderNetwork,
	ProviderTiming,
} from "./contract";
import type { NetworkMeta } from "./payment-line";
import {
	createPaymentMethodRouter,
	inboundRouteCurrency,
	type PaymentMethodRouter,
} from "./payment-method-router";
import type { PaymentErrorAdapter } from "./provider-errors";

export type FlowPort =
	| "collect.send"
	| "collect.query"
	| "inbound"
	| "observe"
	| "authorization";

export const FLOW_PORTS: Readonly<
	Record<ProviderNetwork["flow"], readonly FlowPort[]>
> = {
	PUSH_PROMPT: ["collect.send", "collect.query", "inbound"],
	PAYER_TRANSFER: ["observe"],
};

export type ProviderRegistrationCode =
	| "PROVIDER_NOT_ACTIVE"
	| "PROVIDER_ID_DUPLICATE"
	| "FLOW_PORT_MISSING"
	| "NETWORK_ID_DUPLICATE"
	| "INBOUND_ROUTE_DUPLICATE"
	| "INBOUND_ROUTE_CURRENCY_UNKNOWN"
	| "REGISTRY_SEALED";

export class ProviderRegistrationError extends SenlyError {
	readonly code: ProviderRegistrationCode;
	readonly provider: string;

	constructor(
		code: ProviderRegistrationCode,
		provider: string,
		message: string,
	) {
		super(`Payment provider ${provider} cannot register: ${message}`);
		this.name = "ProviderRegistrationError";
		this.code = code;
		this.provider = provider;
	}
}

interface ServedNetwork {
	id: string;
	flow: ProviderNetwork["flow"];
	x402: boolean;
}

interface Served {
	id: string;
	networks: readonly ServedNetwork[];
	ports: ReadonlySet<FlowPort>;
	routes: readonly (InboundRoute & { currency: Currency | null })[];
}

const served = (adapter: PaymentProviderAdapter): Served => {
	const ports = new Set<FlowPort>();
	if (adapter.collect?.send) ports.add("collect.send");
	if (adapter.collect?.query) ports.add("collect.query");
	if (adapter.inbound) ports.add("inbound");
	if (adapter.observe) ports.add("observe");
	if (adapter.authorization) ports.add("authorization");
	return {
		id: adapter.id,
		networks: adapter.describe().networks.map(({ id, flow, assets }) => ({
			id,
			flow,
			x402: assets.some((asset) => asset.x402 === true),
		})),
		routes: Object.values(adapter.inbound?.routes ?? {}).map((route) => ({
			...route,
			currency: inboundRouteCurrency(adapter, route),
		})),
		ports,
	};
};

const routeKey = (route: InboundRoute): string =>
	`${route.method} ${route.path}`;

type InactiveReason = Exclude<
	Reason,
	{ kind: "missing_package" | "package_load_failed" }
>;

type PublicReason =
	| InactiveReason
	| { kind: "missing_package" | "package_load_failed"; package: string };

const publicReason = (reason: Reason): PublicReason =>
	reason.kind === "missing_package" || reason.kind === "package_load_failed"
		? { kind: reason.kind, package: reason.package }
		: reason;

const reasonPhrase = (reason: PublicReason): string => {
	switch (reason.kind) {
		case "missing_variable":
			return `missing_variable ${[reason.variable, ...(reason.alternatives ?? [])].join(" or ")}`;
		case "invalid_variable":
			return `invalid_variable ${reason.variable} (${reason.code}): ${reason.fix.replace(/\.$/, "")}`;
		case "missing_package":
		case "package_load_failed":
			return `${reason.kind} ${reason.package}`;
		case "instance_mode_changed":
			return `instance_mode_changed (stored mode ${reason.stored})`;
		case "test_network_on_live_instance":
		case "receiving_account_changed":
			return reason.kind;
	}
};

const inactiveNetworks = (provider: ProviderReport) =>
	provider.networks
		.filter((network) => network.state !== "active")
		.map((network) => ({
			id: network.id,
			state: network.state,
			reasons: network.reasons.map(publicReason),
		}));

const inactiveReasonPhrases = (provider: ProviderReport): string[] =>
	inactiveNetworks(provider).flatMap((network) =>
		network.reasons.map(reasonPhrase),
	);

export type RefusalAudience = "buyer" | "operator";

const paymentMethodInactiveError = (
	provider: ProviderReport,
	audience: RefusalAudience,
): ApiError => {
	if (audience === "buyer") {
		return new ApiError(
			SENLY_BASE_ERROR_CODES.PAYMENT_METHOD_INACTIVE.message,
			"PAYMENT_METHOD_INACTIVE",
			400,
			{ provider: provider.key },
		);
	}
	const reasons = inactiveReasonPhrases(provider);
	const error = new ApiError(
		`${provider.name} is inactive on this server: ${reasons.join(" | ")}. Senly sent nothing to the provider.`,
		"PAYMENT_METHOD_INACTIVE",
		400,
		{ provider: provider.key, networks: inactiveNetworks(provider) },
	);
	error.guidance = paymentMethodInactiveGuidance(provider.name, reasons);
	return error;
};

export const assertCatalogProvider = (id: string): void => {
	if (PROVIDER_CATALOG.some(({ adapterId }) => adapterId === id)) return;
	throw new ApiError(
		`Provider ${id} is not supported`,
		"PAYMENT_PROVIDER_NOT_SUPPORTED",
		400,
	);
};

export class ProviderRegistry {
	private readonly adapters = new Map<string, PaymentProviderAdapter>();
	private readonly twins = new Map<string, PaymentProviderAdapter>();
	private readonly retired = new Map<string, PaymentProviderAdapter>();
	private readonly watchOnly = new Map<string, PaymentProviderAdapter>();
	private readonly wording = new Map<string, PaymentErrorAdapter>();
	private readonly providerCalls = new Map<
		PaymentProviderAdapter,
		ProviderCalls
	>();
	private readonly served: Served[] = [];
	private sealed: PaymentMethodRouter | null = null;

	constructor(
		readonly activation: ProvidersReport | null = null,
		private readonly callOptions: ProviderCallOptions = {},
	) {}

	register(adapter: PaymentProviderAdapter): this {
		this.assertOpen(adapter.id);
		this.admit(served(adapter));
		this.adapters.set(adapter.id, adapter);
		this.registerWording(adapter);
		this.callsFor(adapter);
		return this;
	}

	registerTwin(twin: PaymentProviderAdapter): this {
		this.assertOpen(twin.id);
		const candidate = served(twin);
		this.assertFlowPorts(candidate);
		this.assertInboundRouteCurrencies(candidate);
		this.twins.set(twin.id, twin);
		this.registerWording(twin);
		return this;
	}

	registerRetired(adapter: PaymentProviderAdapter): this {
		this.assertOpen(adapter.id);
		this.assertInboundRouteCurrencies(served(adapter));
		this.retired.set(adapter.id, adapter);
		this.registerWording(adapter);
		return this;
	}

	registerWatchOnly(adapter: PaymentProviderAdapter): this {
		this.assertOpen(adapter.id);
		this.watchOnly.set(adapter.id, adapter);
		this.registerWording(adapter);
		this.callsFor(adapter);
		return this;
	}

	watchOnlyAdapters(): readonly PaymentProviderAdapter[] {
		return [...this.watchOnly.values()];
	}

	registerWording(adapter: PaymentErrorAdapter & { id: string }): this {
		if (!this.wording.has(adapter.id)) this.wording.set(adapter.id, adapter);
		return this;
	}

	has(id: string, testClockId: string | null = null): boolean {
		return this.find(id, testClockId) !== undefined;
	}

	errorWording(id: string): PaymentErrorAdapter | undefined {
		return this.wording.get(id);
	}

	ids(): readonly string[] {
		return [...this.adapters.keys()];
	}

	inboundAdapterForPort(
		port: "payout" | "collect",
		scope: { testClock: boolean } = { testClock: false },
	): PaymentProviderAdapter | null {
		const candidates = scope.testClock
			? [...this.adapters.values(), ...this.twins.values()]
			: [...this.adapters.values()];
		for (const candidate of candidates) {
			if (!candidate.inbound) continue;
			if (port === "payout" && candidate.payout !== undefined) return candidate;
			if (port === "collect" && candidate.collect !== undefined)
				return candidate;
		}
		return null;
	}

	payoutPortProviders(): ReadonlySet<string> {
		const providers = new Set<string>();
		for (const adapter of this.adapters.values()) {
			if (adapter.payout !== undefined) providers.add(adapter.id);
		}
		for (const adapter of this.twins.values()) {
			if (adapter.payout !== undefined) providers.add(adapter.id);
		}
		for (const adapter of this.retired.values()) {
			if (adapter.payout !== undefined) providers.add(adapter.id);
		}
		return providers;
	}

	adapter(
		id: string,
		testClockId: string | null = null,
	): PaymentProviderAdapter {
		const adapter = this.find(id, testClockId);
		if (!adapter) throw this.refusal(id, "operator");
		return adapter;
	}

	timing(id: string, testClockId: string | null = null): ProviderTiming | null {
		const adapter = this.find(id, testClockId) ?? this.retired.get(id);
		return adapter ? adapter.describe().timing : null;
	}

	networkAccount(
		id: string,
		network: string,
		testClockId: string | null = null,
	): string | null {
		for (const candidate of [
			this.find(id, testClockId),
			this.watchOnly.get(id),
			this.retired.get(id),
		]) {
			const account = candidate
				?.describe()
				.networks.find((item) => item.id === network)?.accounts[0];
			if (account !== undefined) return account;
		}
		return null;
	}

	networkMeta(id: string, network: string): NetworkMeta | null {
		for (const candidate of [
			this.adapters.get(id),
			this.watchOnly.get(id),
			this.twins.get(id),
			this.retired.get(id),
		]) {
			const found = candidate
				?.describe()
				.networks.find((item) => item.id === network);
			if (found) {
				return {
					name: found.name,
					explorerTxTemplate: found.explorerTxTemplate,
				};
			}
		}
		return null;
	}

	calls(id: string): ProviderCalls {
		const adapter = this.adapters.get(id);
		if (!adapter) throw this.refusal(id, "operator");
		return this.callsFor(adapter);
	}

	callsFor(adapter: PaymentProviderAdapter): ProviderCalls {
		const known = this.providerCalls.get(adapter);
		if (known) return known;
		const calls = createProviderCalls(adapter, this.callOptions);
		this.providerCalls.set(adapter, calls);
		return calls;
	}

	assertActive(
		id: string,
		audience: RefusalAudience = "buyer",
		testClockId: string | null = null,
	): void {
		if (!this.has(id, testClockId)) throw this.refusal(id, audience);
	}

	assertSupports(
		id: string,
		port: FlowPort,
		testClockId: string | null = null,
	): PaymentProviderAdapter {
		const adapter = this.adapter(id, testClockId);
		if (!served(adapter).ports.has(port)) {
			throw new ApiError(
				`Provider ${id} does not support ${port}`,
				"PAYMENT_CAPABILITY_UNSUPPORTED",
				400,
			);
		}
		return adapter;
	}

	router(): PaymentMethodRouter {
		this.sealed ??= createPaymentMethodRouter({
			live: [...this.adapters.values()],
			twins: [...this.twins.values()],
			retired: [...this.retired.values()],
			watchOnly: [...this.watchOnly.values()],
		});
		return this.sealed;
	}

	private assertOpen(id: string): void {
		if (this.sealed) {
			throw new ProviderRegistrationError(
				"REGISTRY_SEALED",
				id,
				"the payment-method router is already built; register every provider before the first payment.",
			);
		}
	}

	shutdown(): void {
		for (const calls of this.providerCalls.values()) calls.shutdown();
	}

	private find(
		id: string,
		testClockId: string | null,
	): PaymentProviderAdapter | undefined {
		return (
			this.adapters.get(id) ?? (testClockId ? this.twins.get(id) : undefined)
		);
	}

	refusal(id: string, audience: RefusalAudience = "buyer"): ApiError {
		const inactive = this.activation?.providers.find(
			(provider) => provider.adapterId === id && provider.status !== "active",
		);
		if (inactive) return paymentMethodInactiveError(inactive, audience);
		return new ApiError(
			`Provider ${id} is not supported`,
			"PAYMENT_PROVIDER_NOT_SUPPORTED",
			400,
		);
	}

	private admit(served: Served): void {
		const refuse = (code: ProviderRegistrationCode, message: string) =>
			new ProviderRegistrationError(code, served.id, message);

		if (this.activation) {
			const report = this.activation.providers.find(
				(provider) => provider.adapterId === served.id,
			);
			if (report?.status !== "active") {
				throw refuse(
					"PROVIDER_NOT_ACTIVE",
					"the activation report marks it inactive; register only providers that inspectProviders() reports active.",
				);
			}
			for (const network of served.networks) {
				const state = report.networks.find(
					({ id }) => id === network.id,
				)?.state;
				if (state !== "active") {
					throw refuse(
						"PROVIDER_NOT_ACTIVE",
						`network ${network.id} is ${state ?? "not in the catalogue"}; build the adapter with its active networks only.`,
					);
				}
			}
		}

		if (this.served.some(({ id }) => id === served.id)) {
			throw refuse(
				"PROVIDER_ID_DUPLICATE",
				"a provider with this id is already registered.",
			);
		}

		this.assertFlowPorts(served);

		const networkIds = new Set(
			this.served.flatMap(({ networks }) => networks.map(({ id }) => id)),
		);
		for (const network of served.networks) {
			if (networkIds.has(network.id)) {
				throw refuse(
					"NETWORK_ID_DUPLICATE",
					`network id ${network.id} is already declared by another network.`,
				);
			}
			networkIds.add(network.id);
		}

		this.assertInboundRouteCurrencies(served);
		const routes = new Set(
			this.served.flatMap(({ routes }) => routes.map(routeKey)),
		);
		for (const route of served.routes) {
			const key = routeKey(route);
			if (routes.has(key)) {
				throw refuse(
					"INBOUND_ROUTE_DUPLICATE",
					`inbound route ${key} is already served.`,
				);
			}
			routes.add(key);
		}

		this.served.push(served);
	}

	private assertInboundRouteCurrencies(served: Served): void {
		for (const route of served.routes) {
			if (route.currency === null) {
				throw new ProviderRegistrationError(
					"INBOUND_ROUTE_CURRENCY_UNKNOWN",
					served.id,
					`inbound route ${routeKey(route)} names network ${route.network}, whose assets do not share one currency from the currency table.`,
				);
			}
		}
	}

	private assertFlowPorts(served: Served): void {
		for (const network of served.networks) {
			for (const port of FLOW_PORTS[network.flow]) {
				if (!served.ports.has(port)) {
					throw new ProviderRegistrationError(
						"FLOW_PORT_MISSING",
						served.id,
						`network ${network.id} uses flow ${network.flow}, which needs the ${port} port.`,
					);
				}
			}
			if (network.x402 && !served.ports.has("authorization")) {
				throw new ProviderRegistrationError(
					"FLOW_PORT_MISSING",
					served.id,
					`network ${network.id} offers the X402 flow, which needs the authorization port.`,
				);
			}
		}
	}
}
