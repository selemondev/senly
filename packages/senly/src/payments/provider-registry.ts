import {
	ApiError,
	paymentMethodInactiveGuidance,
	SenlyError,
} from "@senly/errors";
import { SENLY_BASE_ERROR_CODES } from "@senly/errors/base-error-codes";
import type {
	PaymentProvider as ProviderId,
	TransactionStatus,
} from "@senly/shared";

import { PROVIDER_CATALOG } from "@/core/providers/catalog";
import type {
	ProviderReport,
	ProvidersReport,
	Reason,
} from "@/core/providers/types";
import type { PaymentIntentResponse } from "@/core/schemas";
import type { InternalQueues } from "@/core/types/queues.interface";

import type {
	InboundPort,
	PaymentProviderAdapter,
	ProviderNetwork,
} from "./contract";

export enum ProviderCapability {
	INITIATE_PUSH = "INITIATE_PUSH",
	COLLECT_C2B = "COLLECT_C2B",
	QUERY_STATUS = "QUERY_STATUS",
	REVERSE = "REVERSE",
	PULL_TRANSACTIONS = "PULL_TRANSACTIONS",
	REGISTER_CALLBACKS = "REGISTER_CALLBACKS",
}

export interface ProviderInitiationContext {
	queues: InternalQueues;
	delayMs?: number;
}

export interface ProviderStatusQuery {
	providerTransactionId: string;
}

export interface ProviderReversalRequest {
	providerTransactionId: string;
	amount: number;
	remarks?: string;
	occasion?: string;
}

export interface NormalizedReversalAck {
	accepted: boolean;
	originatorConversationId: string | null;
	conversationId: string | null;
	raw: unknown;
}

export interface NormalizedTransactionState {
	status: TransactionStatus | null;
	providerReference: string | null;
	amount: number | null;
	raw: unknown;
}

export interface ServedNetwork {
	id: string;
	flow: ProviderNetwork["flow"];
}

export type InboundRoute = InboundPort["routes"][number];

export interface PaymentProvider {
	readonly id: ProviderId;
	readonly networks: readonly ServedNetwork[];
	readonly routes: readonly InboundRoute[];
	capabilities(): readonly ProviderCapability[];
	supports(capability: ProviderCapability): boolean;
	initiate(
		context: ProviderInitiationContext,
		intent: PaymentIntentResponse,
	): Promise<void>;
	queryStatus?(query: ProviderStatusQuery): Promise<NormalizedTransactionState>;
	reverse?(request: ProviderReversalRequest): Promise<NormalizedReversalAck>;
}

export type FlowPort = "collect.send" | "collect.query" | "inbound" | "observe";

export const FLOW_PORTS: Readonly<
	Record<ProviderNetwork["flow"], readonly FlowPort[]>
> = {
	PUSH_PROMPT: ["collect.send", "collect.query", "inbound"],
	PAYER_TRANSFER: ["observe"],
};

const CAPABILITY_PORTS: Readonly<
	Partial<Record<ProviderCapability, FlowPort>>
> = {
	[ProviderCapability.INITIATE_PUSH]: "collect.send",
	[ProviderCapability.QUERY_STATUS]: "collect.query",
	[ProviderCapability.REGISTER_CALLBACKS]: "inbound",
	[ProviderCapability.PULL_TRANSACTIONS]: "observe",
};

export type ProviderRegistrationCode =
	| "PROVIDER_NOT_ACTIVE"
	| "PROVIDER_ID_DUPLICATE"
	| "FLOW_PORT_MISSING"
	| "NETWORK_ID_DUPLICATE"
	| "INBOUND_ROUTE_DUPLICATE";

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

interface Served {
	id: string;
	networks: readonly ServedNetwork[];
	ports: ReadonlySet<FlowPort>;
	routes: readonly InboundRoute[];
}

const servedByProvider = (provider: PaymentProvider): Served => ({
	id: provider.id,
	networks: provider.networks,
	routes: provider.routes,
	ports: new Set(
		provider
			.capabilities()
			.flatMap((capability) => CAPABILITY_PORTS[capability] ?? []),
	),
});

const servedByAdapter = (adapter: PaymentProviderAdapter): Served => {
	const ports = new Set<FlowPort>();
	if (adapter.collect?.send) ports.add("collect.send");
	if (adapter.collect?.query) ports.add("collect.query");
	if (adapter.inbound) ports.add("inbound");
	if (adapter.observe) ports.add("observe");
	return {
		id: adapter.id,
		networks: adapter.describe().networks.map(({ id, flow }) => ({ id, flow })),
		routes: adapter.inbound?.routes ?? [],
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

const CATALOG_PROVIDER_IDS: ReadonlySet<string> = new Set(
	PROVIDER_CATALOG.map(({ adapterId }) => adapterId),
);

export const assertCatalogProvider = (id: string): void => {
	if (CATALOG_PROVIDER_IDS.has(id)) return;
	throw new ApiError(
		`Provider ${id} is not supported`,
		"PAYMENT_PROVIDER_NOT_SUPPORTED",
		400,
	);
};

export class ProviderRegistry {
	private readonly providers = new Map<ProviderId, PaymentProvider>();
	private readonly testClockProviders = new Map<ProviderId, PaymentProvider>();
	private readonly adapters = new Map<string, PaymentProviderAdapter>();
	private readonly served: Served[] = [];

	constructor(readonly activation: ProvidersReport | null = null) {}

	register(provider: PaymentProvider): this {
		this.admit(servedByProvider(provider));
		this.providers.set(provider.id, provider);
		return this;
	}

	registerTestClock(provider: PaymentProvider): this {
		this.testClockProviders.set(provider.id, provider);
		return this;
	}

	registerAdapter(adapter: PaymentProviderAdapter): this {
		this.admit(servedByAdapter(adapter));
		this.adapters.set(adapter.id, adapter);
		return this;
	}

	has(id: ProviderId, testClockId: string | null = null): boolean {
		return this.find(id, testClockId) !== undefined;
	}

	list(): readonly PaymentProvider[] {
		return [...this.providers.values()];
	}

	adapter(id: string): PaymentProviderAdapter {
		const adapter = this.adapters.get(id);
		if (!adapter) throw this.refusal(id, "operator");
		return adapter;
	}

	resolve(id: ProviderId, testClockId: string | null = null): PaymentProvider {
		const provider = this.find(id, testClockId);
		if (!provider) throw this.refusal(id, "operator");
		return provider;
	}

	assertActive(
		id: ProviderId,
		audience: RefusalAudience = "buyer",
		testClockId: string | null = null,
	): void {
		if (!this.has(id, testClockId)) throw this.refusal(id, audience);
	}

	capabilities(id: ProviderId): readonly ProviderCapability[] {
		return this.resolve(id).capabilities();
	}

	assertSupports(
		id: ProviderId,
		capability: ProviderCapability,
		testClockId: string | null = null,
	): PaymentProvider {
		const provider = this.resolve(id, testClockId);
		if (!provider.supports(capability)) {
			throw new ApiError(
				`Provider ${id} does not support ${capability}`,
				"PAYMENT_CAPABILITY_UNSUPPORTED",
				400,
			);
		}
		return provider;
	}

	private find(
		id: ProviderId,
		testClockId: string | null,
	): PaymentProvider | undefined {
		return (
			this.providers.get(id) ??
			(testClockId ? this.testClockProviders.get(id) : undefined)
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

		for (const network of served.networks) {
			for (const port of FLOW_PORTS[network.flow]) {
				if (!served.ports.has(port)) {
					throw refuse(
						"FLOW_PORT_MISSING",
						`network ${network.id} uses flow ${network.flow}, which needs the ${port} port.`,
					);
				}
			}
		}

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
}
