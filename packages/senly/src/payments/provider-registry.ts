import {
	ApiError,
	paymentMethodInactiveGuidance,
	SenlyError,
} from "@senly/errors";
import { SENLY_BASE_ERROR_CODES } from "@senly/errors/base-error-codes";
import type {
	PaymentProvider,
	ProviderRegistry as ConfiguredRegistry,
} from "@senly/provider";
import { parseCurrency, type Currency } from "@senly/shared";

import {
	createProviderCalls,
	type ProviderCallOptions,
	type ProviderCalls,
} from "@/core/circuit-breaker/provider-call-policy";
import { currentCatalog } from "@/core/providers/catalog";
import type {
	ProviderReport,
	ProvidersReport,
	Reason,
} from "@/core/providers/types";

import { ClockPrompt } from "./clock-prompt";
import { ConfiguredPrompt } from "./configured-prompt";
import type {
	BalanceReports,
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

type PayoutAdapter = {
	id: string;
	policy: NonNullable<PaymentProviderAdapter["payoutPolicy"]>;
};

type BalanceTarget = {
	app: string;
	provider: string;
	purpose: "collect" | "payout";
	available: boolean;
} & (
	| {
			kind: "configured";
			source: ConfiguredRegistry["balanceSources"][number];
			registry: ConfiguredRegistry;
	  }
	| { kind: "adapter"; reports: BalanceReports; active: boolean }
);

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

const served = (
	adapter: PaymentProviderAdapter,
	configured: ConfiguredRegistry | undefined,
): Served => {
	const ports = new Set<FlowPort>();
	if (adapter instanceof ConfiguredPrompt && adapter.registry === configured) {
		ports.add("collect.send");
		ports.add("collect.query");
		if (
			configured.callbacks.some(
				(route) => route.registration === adapter.id && route.kind === "event",
			)
		)
			ports.add("inbound");
	}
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
	if (provider.testClockOnly)
		return new ApiError(
			`${provider.name} is available only on test clocks.`,
			"PAYMENT_METHOD_INACTIVE",
			400,
			{ provider: provider.key },
		);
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

export const assertCatalogProvider = (
	id: string,
	registered?: ConfiguredRegistry,
	catalog = currentCatalog(),
): void => {
	const known =
		registered?.sources.some(({ registration }) => registration === id) ||
		catalog.some(({ adapterId }) => adapterId === id);
	if (known) return;
	throw new ApiError(
		`Provider ${id} is not supported`,
		"PAYMENT_PROVIDER_NOT_SUPPORTED",
		400,
	);
};

type WordingOwner = PaymentErrorAdapter & { id: string };

export class ProviderRegistry {
	private readonly inactive = new Map<string, PaymentProviderAdapter>();
	private readonly adapters = new Map<string, PaymentProviderAdapter>();
	private readonly twins = new Map<string, PaymentProviderAdapter>();
	private readonly retired = new Map<string, PaymentProviderAdapter>();
	private readonly watchOnly = new Map<string, PaymentProviderAdapter>();
	private readonly wording = new Map<string, WordingOwner>();
	private readonly providerCalls = new Map<
		PaymentProviderAdapter,
		ProviderCalls
	>();
	private readonly served: Served[] = [];
	private readonly simulated: Served[] = [];
	private sealed: PaymentMethodRouter | null = null;

	constructor(
		readonly activation: ProvidersReport | null = null,
		private readonly callOptions: ProviderCallOptions = {},
		readonly configured?: ConfiguredRegistry,
		readonly catalog = currentCatalog(),
	) {}

	register(adapter: PaymentProviderAdapter): this {
		this.assertOpen(adapter);
		this.admit(served(adapter, this.configured));
		this.adapters.set(adapter.id, adapter);
		this.registerWording(adapter);
		this.callsFor(adapter);
		return this;
	}

	registerTwin(twin: PaymentProviderAdapter): this {
		this.assertOpen(twin);
		if (
			[this.adapters, this.inactive, this.retired, this.watchOnly].some(
				(group) => group.get(twin.id) === twin,
			)
		)
			throw new ProviderRegistrationError(
				"PROVIDER_ID_DUPLICATE",
				twin.id,
				"a test clock needs its own adapter instance.",
			);
		this.admit(served(twin, undefined), twin);
		this.twins.set(twin.id, twin);
		this.registerWording(twin);
		return this;
	}

	registerInactive(adapter: PaymentProviderAdapter): this {
		this.assertOpen(adapter);
		this.registerWording(adapter);
		this.inactive.set(adapter.id, adapter);
		return this;
	}

	registerRetired(adapter: PaymentProviderAdapter): this {
		this.assertOpen(adapter);
		this.assertInboundRouteCurrencies(served(adapter, undefined));
		this.retired.set(adapter.id, adapter);
		this.registerWording(adapter);
		return this;
	}

	registerWatchOnly(adapter: PaymentProviderAdapter): this {
		this.assertOpen(adapter);
		this.watchOnly.set(adapter.id, adapter);
		this.registerWording(adapter);
		this.callsFor(adapter);
		return this;
	}

	watchOnlyAdapters(): readonly PaymentProviderAdapter[] {
		return [...this.watchOnly.values()];
	}

	private assertWordingOwner(adapter: WordingOwner): void {
		for (const id of [adapter.id, adapter.errors?.providerId]) {
			if (id === undefined) continue;
			const existing = this.wording.get(id);
			if (existing && existing.id !== adapter.id)
				throw new ProviderRegistrationError(
					"PROVIDER_ID_DUPLICATE",
					adapter.id,
					`provider error ID ${id} belongs to ${existing.id}.`,
				);
		}
	}

	registerWording(adapter: WordingOwner): this {
		this.assertWordingOwner(adapter);
		const owner = this.wording.get(adapter.id) ?? adapter;
		this.wording.set(adapter.id, owner);
		const alias = adapter.errors?.providerId;
		if (alias !== undefined) this.wording.set(alias, owner);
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
		const candidates = (scope.testClock ? this.twins : this.adapters).values();
		for (const candidate of candidates) {
			if (!candidate.inbound) continue;
			if (port === "payout" && candidate.payout !== undefined) return candidate;
			if (port === "collect" && candidate.collect !== undefined)
				return candidate;
		}
		return null;
	}

	private balanceTargets(): BalanceTarget[] {
		const registry = this.configured;
		if (registry)
			return registry.balanceSources
				.filter((source) => source.testClock === null)
				.map((source) => ({
					kind: "configured",
					registry,
					source,
					app: source.registration,
					provider: source.registration,
					purpose: "payout",
					available: true,
				}));
		const targets: BalanceTarget[] = [];
		for (const adapter of [
			...this.adapters.values(),
			...this.inactive.values(),
		]) {
			const reports = adapter.balanceReports;
			if (!reports) continue;
			const active = this.adapters.get(adapter.id) === adapter;
			const accounts = active
				? adapter.balance?.accounts(reports.network)
				: undefined;
			for (const purpose of ["collect", "payout"] as const) {
				targets.push({
					kind: "adapter",
					reports,
					active,
					provider: adapter.id,
					purpose,
					app: reports.apps[purpose],
					available: !!accounts?.some((account) => account.purpose === purpose),
				});
			}
		}
		return targets;
	}

	resolveBalance(app?: string): BalanceTarget {
		const matches = this.balanceTargets().filter((target) =>
			app === undefined ? target.purpose === "payout" : target.app === app,
		);
		if (matches.length === 1) return matches[0]!;
		if (!matches.length && app !== undefined)
			throw new ApiError("Unknown balance account.", "VALIDATION_ERROR", 400, {
				param: "app",
			});
		throw new ApiError(
			matches.length
				? "Choose a unique balance account using app."
				: "No provider offers a balance request.",
			"PAYMENT_CAPABILITY_UNSUPPORTED",
			409,
		);
	}

	accountBalanceApps() {
		const targets = this.balanceTargets().filter((target) => target.available);
		const first = targets[0];
		if (!first || targets.some((target) => target.provider !== first.provider))
			return null;
		const collect =
			targets.find((target) => target.purpose === "collect")?.app ?? null;
		const payout =
			targets.find((target) => target.purpose === "payout")?.app ?? null;
		if (collect === payout) return null;
		return { provider: first.provider, collect, payout };
	}

	refundPolicy(
		id: string,
		testClockId: string | null,
	): PaymentProviderAdapter["refundPolicy"] {
		const adapter =
			this.find(id, testClockId) ??
			(testClockId === null ? this.inactive.get(id) : undefined);
		return adapter?.refundPolicy;
	}
	payoutAdapter(currency: Currency): PayoutAdapter {
		const policies = [
			...this.adapters.values(),
			...this.inactive.values(),
		].filter((adapter) => adapter.payoutPolicy);
		const candidates =
			policies.length === 1
				? policies
				: policies.filter(
						(adapter) => adapter.describe().customerPayoutCurrency === currency,
					);
		if (candidates.length !== 1 || !candidates[0]?.payoutPolicy)
			throw new ApiError(
				"A payout requires one provider for the selected currency.",
				"PAYMENT_CAPABILITY_UNSUPPORTED",
				409,
			);
		return { id: candidates[0].id, policy: candidates[0].payoutPolicy };
	}
	customerPayout(scope: { testClock: boolean; provider?: string }) {
		if (!scope.testClock && this.configured?.sources.length) {
			const sources = this.configured.payoutSources.filter(
				(source) => !scope.provider || source.registration === scope.provider,
			);
			const first = sources[0];
			if (sources.length !== 1 || !first || first.currencies.length !== 1)
				return null;
			return {
				provider: first.registration,
				currency: first.currencies[0]!,
				step: 1,
				min: 1,
				max: Number.MAX_SAFE_INTEGER,
				...first.rules?.[first.currencies[0]!],
			};
		}
		const candidates = (scope.testClock ? this.twins : this.adapters).values();
		for (const adapter of candidates) {
			if (scope.provider !== undefined && adapter.id !== scope.provider)
				continue;
			if (!scope.testClock && !adapter.payout) continue;
			const currency = adapter.describe().customerPayoutCurrency;
			if (!currency) continue;
			const rules = this.router().amountRulesForProvider(
				adapter.id,
				currency,
				scope,
			);
			if (rules) return { provider: adapter.id, currency, ...rules };
		}
		return null;
	}

	payoutPortProviders(): ReadonlySet<string> {
		const providers = new Set<string>(
			this.configured?.payoutSources.map((source) => source.registration),
		);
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
		const adapter =
			this.find(id, testClockId) ??
			(testClockId === null ? this.retired.get(id) : undefined);
		return adapter ? adapter.describe().timing : null;
	}

	networkAccount(
		id: string,
		network: string,
		testClockId: string | null = null,
	): string | null {
		if (testClockId !== null)
			return (
				this.find(id, testClockId)
					?.describe()
					.networks.find((item) => item.id === network)?.accounts[0] ?? null
			);
		const source = this.configured?.sources.find((s) => s.registration === id);
		if (source) {
			if (
				!this.activation?.providers.some(
					(provider) =>
						provider.adapterId === id &&
						provider.networks.some((entry) => entry.id === network),
				)
			)
				return null;
			return source.account;
		}
		for (const candidate of [
			this.adapters.get(id),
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
		if (!served(adapter, this.configured).ports.has(port)) {
			throw new ApiError(
				`Provider ${id} does not support ${port}`,
				"PAYMENT_CAPABILITY_UNSUPPORTED",
				400,
			);
		}
		return adapter;
	}

	phoneConfirmation(testClock: boolean) {
		const adapters = testClock ? this.twins : this.adapters;
		const [choice, other] = [...adapters.values()].flatMap((adapter) =>
			adapter
				.describe()
				.networks.flatMap((network) =>
					network.flow === "PUSH_PROMPT" && network.payer.type === "phone"
						? [{ provider: adapter.id, network }]
						: [],
				),
		);
		if (!choice || other) return null;
		const { network, provider } = choice;
		const preferences = new Set(
			Object.entries(this.configured?.methods[provider] ?? {}).flatMap(
				([channel, method]) =>
					method.flow === "PUSH_PROMPT" &&
					(method.network ?? channel) === network.id &&
					method.confirmationCurrency
						? [method.confirmationCurrency]
						: [],
			),
		);
		const [asset, extra] = network.assets.filter(
			(asset) =>
				!preferences.size || preferences.has(parseCurrency(asset.unit)),
		);
		if (!asset || extra) return null;
		const currency = parseCurrency(asset.unit);
		const rules = this.router().amountRulesForProvider(provider, currency, {
			testClock,
		});
		if (!rules) return null;
		const step = BigInt(rules.step);
		const amount = Number(
			((BigInt(Math.max(1, rules.min)) + step - 1n) / step) * step,
		);
		if (
			!Number.isSafeInteger(amount) ||
			(rules.max !== null && amount > rules.max)
		)
			return null;
		return {
			provider,
			network: network.id,
			label: network.name,
			currency,
			amount,
		};
	}

	router(): PaymentMethodRouter {
		this.sealed ??= createPaymentMethodRouter(
			{
				live: [...this.adapters.values()],
				twins: [...this.twins.values()],
				retired: [...this.retired.values()],
				watchOnly: [...this.watchOnly.values()],
			},
			this.configured?.payments.amountStep,
		);
		return this.sealed;
	}

	private assertOpen(adapter: WordingOwner): void {
		if (this.sealed) {
			throw new ProviderRegistrationError(
				"REGISTRY_SEALED",
				adapter.id,
				"the payment-method router is already built; register every provider before the first payment.",
			);
		}
		if (this.twins.get(adapter.id) === adapter)
			throw new ProviderRegistrationError(
				"PROVIDER_ID_DUPLICATE",
				adapter.id,
				"this adapter instance is already registered for test clocks.",
			);
		this.assertWordingOwner(adapter);
	}

	shutdown(): void {
		for (const calls of this.providerCalls.values()) calls.shutdown();
	}

	private find(
		id: string,
		testClockId: string | null,
	): PaymentProviderAdapter | undefined {
		if (testClockId === null) return this.adapters.get(id);
		return testClockId ? this.twins.get(id) : undefined;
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

	private admit(served: Served, twin?: PaymentProviderAdapter): void {
		const registrations = twin ? this.simulated : this.served;
		const refuse = (code: ProviderRegistrationCode, message: string) =>
			new ProviderRegistrationError(code, served.id, message);

		if (!twin && this.activation) {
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

		if (registrations.some(({ id }) => id === served.id)) {
			throw refuse(
				"PROVIDER_ID_DUPLICATE",
				"a provider with this id is already registered.",
			);
		}

		this.assertFlowPorts(served, twin instanceof ClockPrompt);

		const networkIds = new Set(
			registrations.flatMap(({ networks }) => networks.map(({ id }) => id)),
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
			registrations.flatMap(({ routes }) => routes.map(routeKey)),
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

		registrations.push(served);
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

	private assertFlowPorts(served: Served, simulatedPrompt = false): void {
		for (const network of served.networks) {
			for (const port of FLOW_PORTS[network.flow]) {
				if (simulatedPrompt && port === "inbound") continue;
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

export function createPaymentRegistry(
	{
		registry,
		report,
	}: { registry: ConfiguredRegistry; report: ProvidersReport },
	providers: Readonly<Record<string, PaymentProvider>>,
	catalog = currentCatalog(),
) {
	const payments = new ProviderRegistry(report, {}, registry, catalog);
	for (const [id, provider] of Object.entries(providers)) {
		if (!provider.paymentErrors) continue;
		const networks = Object.entries(provider.methods).map(
			([channel, method]) => ({
				id: method.network ?? channel,
				name: method.name,
			}),
		);
		payments.registerWording({
			id,
			errors: { ...provider.paymentErrors(), providerId: id },
			describe: () => ({ networks }),
		});
	}
	for (const prompt of ConfiguredPrompt.from(registry, providers))
		payments.register(prompt);
	return payments;
}
