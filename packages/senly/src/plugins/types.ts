import type { LogFieldInput } from "@senly/logger";
import type { CallbackRelayPolicy, SplitPayoutFactory } from "@senly/provider";
import type { TableBuilder, TableIR } from "@senly/schema/engine";
import type { TaxBehavior } from "@senly/shared";
import type { EndpointOptions, StrictEndpoint } from "better-call";
import type { Job, JobsOptions } from "bullmq";

import type { PaymentMiddleware } from "../api";
import type { EventDataFor } from "../db/adapters/internal/adapter-event-types";
import type {
	ReportingResource,
	ReportingValue,
	ReportingValueInput,
} from "../reporting/reporting-values";
import type { SenlyRuntimeEvents } from "../runtime/events";
import type {
	BenefitResponse,
	CapWebhookLists,
	CustomerResponse,
	EventResponse,
	InvoiceExternalReferenceInput,
	InvoiceResponse,
	JsonValue,
	RefundResponse,
	SenlyWebhookEvent,
	SenlyWebhookEventEnvelope,
	UsageAlertThreshold,
} from "../schemas";
import type { SmsJobData } from "../sms/sender";
import type { InternalAdapter } from "../types/context";
import type { DBAdapter } from "../types/db/adapter";
import type { SenlyOptions } from "../types/init";
import type { EmailJobData } from "../types/queues.interface";
import type { RateLimitCategory } from "../types/redis";
import type { StandardSchemaV1 } from "../types/standard-schema-spec";
import type { BuiltinUsageAlertChannel } from "./id";

export interface SenlyPluginEndpointTree {
	[key: string]:
		| StrictEndpoint<string, EndpointOptions, unknown>
		| SenlyPluginEndpointTree;
}

export type SenlyPluginEndpointScope = "rpc" | "server" | "http";

export type SenlyPluginCallbackIntakeVerifier = "payout" | "collect";

export type SenlyPluginCallbackIntake = {
	readonly relay?: Pick<
		Extract<CallbackRelayPolicy, { delivery: "queue" }>,
		"allowedIps" | "responseBody" | "label"
	>;
	/** Relative POST path without leading slash (e.g. "splits/callbacks/mobile-money/result"). */
	readonly path: string;
	/** Active payment provider port whose inbound verifier validates callback source trust during intake. */
	readonly verifyVia: SenlyPluginCallbackIntakeVerifier;
};

// STRUCTURAL: another plugin's erased endpoint; its input and output are that plugin's schema types, and StrictEndpoint's contravariance rules out a generic type.
export type SenlyWrappedEndpoint = {
	(data?: unknown): Promise<unknown>;
	path?: string | undefined;
	options?: EndpointOptions | undefined;
};

export interface SenlyWrappedEndpointTree {
	[key: string]: SenlyWrappedEndpoint | SenlyWrappedEndpointTree;
}

// STRUCTURAL: the parse boundary itself; `parse` accepts any value by contract.
export interface SenlyParserSchema<Output = unknown> {
	parse(value: unknown): Output;
}

export type SenlyPayloadSchema<Output = unknown> =
	| StandardSchemaV1<unknown, Output>
	| SenlyParserSchema<Output>;

export type SenlyPluginEventDefinition<
	Name extends string = string,
	Payload = unknown,
> = {
	name: Name;
	schema?: SenlyPayloadSchema<Payload> | undefined;
	webhook?: boolean | undefined;
};

export type SenlyPluginEvents = Record<string, SenlyPluginEventDefinition>;

export type SenlyPluginErrorDefinition<Code extends string = string> = {
	code: Code;
	message: string;
	statusCode?: number | undefined;
};

export type SenlyPluginJobDefinition<Payload = unknown> = {
	handler: (payload: Payload, ctx: SenlyPluginContext) => void | Promise<void>;
	options?: JobsOptions | undefined;
	/** Runs once after the last attempt fails, with the error from that attempt. */
	onFailed?:
		| ((
				payload: Payload,
				error: Error,
				ctx: SenlyPluginContext,
		  ) => void | Promise<void>)
		| undefined;
};

export type SenlyPluginJobMap = Record<string, SenlyPluginJobDefinition<never>>;

export type SenlyPluginTableDefinition =
	| TableBuilder
	| TableIR
	| { name?: string; modelName?: string };

export type SenlyPluginSchema = {
	tables?: Record<string, SenlyPluginTableDefinition>;
};

export interface SenlyEndpointRegistry {
	register(namespace: string, endpoints: SenlyWrappedEndpointTree): void;
	get<T = SenlyWrappedEndpointTree>(namespace: string): T | null;
	require<T = SenlyWrappedEndpointTree>(namespace: string): T;
	has(namespace: string): boolean;
}

export interface SenlyPluginLogger {
	set(context: LogFieldInput): void;
	debug(message: string, ...args: unknown[]): void;
	info(message: string, ...args: unknown[]): void;
	warn(message: string, ...args: unknown[]): void;
	error(message: string, ...args: unknown[]): void;
}

/** Middleware for better-call's `use` chain and plugin mounts. */
// STRUCTURAL: better-call middleware returns arbitrary context enrichments or void; the host forwards it without inspecting the value.
export type SenlyPluginMiddleware = (
	context: never,
) => Promise<unknown> | unknown;

export type SenlyPluginMiddlewareMount = {
	path: string;
	middleware: SenlyPluginMiddleware;
};

export type SenlyPluginRateLimitOptions =
	| RateLimitCategory
	| {
			max: number;
			window: number;
			/** Redis counter key per client IP; defaults to `plugin:<pluginId>`. */
			key?: string | undefined;
	  };

/** Invoice hook payload: the stored invoice with its lines and tax, and its customer. */
export type SenlyInvoiceHookEvent = {
	invoiceId: string;
	invoice: InvoiceResponse;
	customer: CustomerResponse | null;
};

/** Refund hook payload; `invoice` is null when the refunded payment has no invoice. */
export type SenlyRefundHookEvent = {
	refundId: string;
	refund: RefundResponse;
	invoice: InvoiceResponse | null;
	customer: CustomerResponse | null;
};

export type SenlyUsageAlertNotification = {
	customerId: string;
	usageAlertId: string;
	meter: { id: string | null; name: string | null };
	usage: number;
	limit: number | null;
	threshold: UsageAlertThreshold;
	blocked: boolean;
	idempotencyKey: string;
	finalAttempt: boolean;
	signal: AbortSignal;
	text: string;
};

type UsageAlertHandler = (
	event: SenlyUsageAlertNotification,
	ctx: SenlyPluginContext,
) => void | Promise<void>;

export type SenlyPluginHooks = Partial<{
	onCustomerResolved(
		event: { customerId: string; authSubjectId?: string },
		ctx: SenlyPluginContext,
	): void | Promise<void>;
	onCustomerCreated(
		event: { customerId: string },
		ctx: SenlyPluginContext,
	): void | Promise<void>;
	onSubscriptionCreated(
		event: { subscriptionId: string },
		ctx: SenlyPluginContext,
	): void | Promise<void>;
	onSubscriptionUpdated(
		event: { subscriptionId: string },
		ctx: SenlyPluginContext,
	): void | Promise<void>;
	onInvoiceFinalized(
		event: SenlyInvoiceHookEvent,
		ctx: SenlyPluginContext,
	): void | Promise<void>;
	onInvoicePaid(
		event: SenlyInvoiceHookEvent,
		ctx: SenlyPluginContext,
	): void | Promise<void>;
	onInvoiceVoided(
		event: SenlyInvoiceHookEvent,
		ctx: SenlyPluginContext,
	): void | Promise<void>;
	onRefundSucceeded(
		event: SenlyRefundHookEvent,
		ctx: SenlyPluginContext,
	): void | Promise<void>;
	onPaymentSucceeded(
		event: { paymentIntentId: string },
		ctx: SenlyPluginContext,
	): void | Promise<void>;
	onBenefitGranted(
		event: {
			benefitGrantId: string;
			benefitId: string;
			customerId: string;
			benefitType: string;
			subscriptionId?: string | null;
		},
		ctx: SenlyPluginContext,
	): void | Promise<void>;
	onBenefitRevoked(
		event: {
			benefitGrantId: string;
			benefitId: string;
			customerId: string;
			benefitType: string;
			subscriptionId?: string | null;
		},
		ctx: SenlyPluginContext,
	): void | Promise<void>;
}>;

export type SenlyPluginEventData = Record<string, JsonValue | undefined>;

export type SenlyPluginEventEmitOptions = {
	objectType?: string | undefined;
	objectId?: string | undefined;
	idempotencyKey?: string | undefined;
};

export type SenlyPluginContext = {
	pluginId: string;
	namespace: string;
	appName: string;
	baseURL: string;
	readonly splitPayouts?: readonly SplitPayoutFactory[];
	readonly tunnelURL?: string | undefined;
	/** Registered routes without any payment-specific query parameters. */
	readonly providerCallbacks?: readonly {
		relay: CallbackRelayPolicy;
		providerId: string;
		mode: "test" | "live";
		kind: "event" | "return" | "validation";
		url: string;
	}[];
	version: string;
	secret: string;
	options: SenlyOptions;
	adapter: DBAdapter;
	internalAdapter: InternalAdapter;
	runtimeEvents: SenlyRuntimeEvents;
	/** Lifecycle events for identity bridges that resolve or create customers outside core routes. */
	lifecycle: {
		customerResolved(event: {
			customerId: string;
			authSubjectId?: string;
		}): Promise<void>;
		customerCreated(event: { customerId: string }): Promise<void>;
	};
	endpoints: SenlyEndpointRegistry;
	logger: SenlyPluginLogger;
	rateLimit(options: SenlyPluginRateLimitOptions): PaymentMiddleware;
	events: {
		emit(
			name: string,
			data: SenlyPluginEventData,
			options?: SenlyPluginEventEmitOptions,
		): Promise<EventResponse>;
	};
	jobs: {
		enqueue<Payload>(
			name: string,
			payload: Payload,
			options?: JobsOptions,
		): Promise<Job | null>;
	};
	email: {
		enqueue(data: EmailJobData): Promise<Job | null>;
	};
	sms: {
		enqueue(
			data: SmsJobData,
			options: { idempotencyKey: string },
		): Promise<Job | null>;
	};
	invoices: {
		/** Stores this plugin's reference on the invoice under its namespace and emits `invoice.updated`. */
		setExternalReference(
			invoiceId: string,
			reference: InvoiceExternalReferenceInput,
		): Promise<InvoiceResponse>;
	};
	reporting: {
		/** Stores or replaces a merchant reporting value on an invoice, credit note, payment intent, refund, or payout. */
		set(
			resource: ReportingResource,
			id: string,
			value: ReportingValueInput,
		): Promise<ReportingValue>;
	};
};

export type { ReportingResource, ReportingValue, ReportingValueInput };

type SenlyVersionNumber = `${number}`;
export type SenlyExactVersion =
	| SenlyVersionNumber
	| `${SenlyVersionNumber}.${SenlyVersionNumber}`
	| `${SenlyVersionNumber}.${SenlyVersionNumber}.${SenlyVersionNumber}`;
export type SenlyPluginVersion =
	| SenlyExactVersion
	| `${SenlyExactVersion}-${string}`
	| `${SenlyExactVersion}+${string}`
	| `${SenlyExactVersion}-${string}+${string}`;

// STRUCTURAL: erased endpoint leaf for generic plugin trees; StrictEndpoint is contravariant in its options, so `(...args: never[]) => unknown` is the sound supertype.
export type SenlyPluginEndpointLeaf = (...args: never[]) => unknown;
export type SenlyPluginEndpointNode =
	| SenlyPluginEndpointLeaf
	| SenlyPluginEndpointMap;
export type SenlyPluginEndpointMap = {
	[key: string]: SenlyPluginEndpointNode;
};

export type SenlyPlugin<
	Id extends string = string,
	Endpoints extends SenlyPluginEndpointMap = SenlyPluginEndpointMap,
	Events extends SenlyPluginEvents = SenlyPluginEvents,
> = {
	id: Id;
	version?: SenlyPluginVersion | undefined;
	schema?: SenlyPluginSchema | undefined;
	events?: Events | undefined;
	callbackIntake?: readonly SenlyPluginCallbackIntake[] | undefined;
	endpoints?: ((ctx: SenlyPluginContext) => Endpoints) | undefined;
	/** Applies to this plugin's HTTP-routed endpoints only; SDK and server-scoped calls bypass it. */
	middlewares?: SenlyPluginMiddlewareMount[] | undefined;
	usageAlert?: Id extends BuiltinUsageAlertChannel
		? never
		: UsageAlertHandler | undefined;
	usageAlertCancelled?: (
		idempotencyKey: string,
		ctx: SenlyPluginContext,
	) => void | Promise<void>;
	jobs?: ((ctx: SenlyPluginContext) => SenlyPluginJobMap) | undefined;
	/** Use the event delivery log instead of inline benefit announcements. */
	benefitHookDelivery?: "event" | undefined;
	hooks?: SenlyPluginHooks | undefined;
	/** Runs before a benefit create or properties update is written; a throw rejects the request. */
	validateBenefit?:
		| ((
				input: { type: string; properties: BenefitResponse["properties"] },
				ctx: SenlyPluginContext,
		  ) => void | Promise<void>)
		| undefined;
	/** Splits a product line into net amount and tax; synchronous and pure. At most one plugin may provide it. */
	calculateLineTax?:
		| ((input: {
				amount: number;
				taxRate: number;
				taxBehavior: `${TaxBehavior}`;
				productId: string;
				priceId?: string | undefined;
				customerId?: string | undefined;
				currency: string;
		  }) => { amount: number; taxAmount: number })
		| undefined;
	init?: ((ctx: SenlyPluginContext) => void | Promise<void>) | undefined;
};

export type SenlyAnyPlugin = SenlyPlugin<
	string,
	SenlyPluginEndpointMap,
	SenlyPluginEvents
>;

export const defineSenlyPlugin = <const T extends SenlyAnyPlugin>(
	plugin: T &
		(T["id"] extends BuiltinUsageAlertChannel
			? { usageAlert?: never }
			: unknown),
): T => plugin;

export const defineSenlyEvent = <const T extends SenlyPluginEventDefinition>(
	event: T,
): T => event;

export const defineSenlyEvents = <const T extends SenlyPluginEvents>(
	events: T,
): T => events;

export const defineSenlyJob = <Payload = unknown>(
	job: SenlyPluginJobDefinition<Payload>,
): SenlyPluginJobDefinition<Payload> => job;

export type InferPluginEndpoints<P> =
	P extends SenlyPlugin<string, infer Endpoints, SenlyPluginEvents>
		? Endpoints
		: never;

type LastPathSegment<S extends string> =
	S extends `${infer _Head}/${infer Tail}` ? LastPathSegment<Tail> : S;

type StripLeadingScope<S extends string> = S extends `@${infer Rest}`
	? StripLeadingScope<Rest>
	: S;

type Separator = "-" | "_" | "." | ":" | "/";

type Camelize<S extends string> =
	S extends `${infer Head}${Separator}${infer Tail}`
		? `${Head}${Capitalize<Camelize<Tail>>}`
		: S;

export type PluginNamespaceFromId<Id extends string> = Camelize<
	LastPathSegment<StripLeadingScope<Id>>
>;

type OmitNever<T> = {
	[K in keyof T as T[K] extends never ? never : K]: T[K];
};

type FlattenEndpointLeaf<T> =
	T extends StrictEndpoint<string, infer Opts, infer R>
		? Opts extends {
				metadata: { scope: "http" | "server" };
			}
			? never
			: Opts extends { body: infer B }
				? (
						data: B extends StandardSchemaV1
							? StandardSchemaV1.InferOutput<B>
							: B extends SenlyParserSchema<infer Parsed>
								? Parsed
								: B,
					) => Promise<R>
				: Opts extends { query: infer Q }
					? (
							data?: Q extends StandardSchemaV1
								? StandardSchemaV1.InferOutput<Q>
								: Q extends SenlyParserSchema<infer Parsed>
									? Parsed
									: Q,
						) => Promise<R>
					: () => Promise<R>
		: never;

type FlattenEndpoint<T> =
	T extends StrictEndpoint<string, infer _Opts, infer _R>
		? FlattenEndpointLeaf<T>
		: T extends SenlyPluginEndpointMap
			? string extends keyof T
				? {}
				: OmitNever<{ [K in keyof T]: FlattenEndpoint<T[K]> }>
			: T;

type PluginEndpointsFor<P> = P extends {
	endpoints?: (...args: never[]) => infer R;
}
	? string extends keyof R
		? {}
		: FlattenEndpoint<R>
	: {};

type PluginNamespaceObject<P> = P extends {
	id: infer Id extends string;
	// STRUCTURAL: unconstrained because concrete endpoint trees don't extend the generic tree; `PluginEndpointsFor` infers the real one.
	endpoints: (...args: never[]) => unknown;
}
	? keyof PluginEndpointsFor<P> extends never
		? {}
		: {
				[K in PluginNamespaceFromId<Id>]: PluginEndpointsFor<P>;
			}
	: {};

type UnionToIntersection<U> = (
	U extends unknown ? (arg: U) => void : never
) extends (arg: infer I) => void
	? I
	: never;

export type PluginNamespacesFromPlugins<Plugins> =
	Plugins extends readonly (infer P)[]
		? UnionToIntersection<PluginNamespaceObject<P>>
		: {};

type PluginEventPayload<Event, Name extends string> = Event extends {
	schema: infer Schema;
}
	? Schema extends StandardSchemaV1
		? StandardSchemaV1.InferOutput<Schema>
		: Schema extends SenlyParserSchema<infer Parsed>
			? Parsed
			: EventDataFor<Name>
	: EventDataFor<Name>;

type PluginWebhookEvent<Event> = Event extends {
	name: infer Name extends string;
	webhook: true;
}
	? SenlyWebhookEventEnvelope<
			Name,
			CapWebhookLists<PluginEventPayload<Event, Name>>
		>
	: never;

type DeclaredKeys<T> = keyof {
	[K in keyof T as string extends K ? never : K]: T[K];
};

type PluginWebhookEvents<Plugin> = Plugin extends {
	events?: infer Events;
}
	? Events extends SenlyPluginEvents
		? PluginWebhookEvent<Events[DeclaredKeys<Events>]>
		: never
	: never;

type AllWebhookEvents<Options extends SenlyOptions> =
	| SenlyWebhookEvent
	| PluginWebhookEvents<NonNullable<Options["plugins"]>[number]>;

export type InferWebhookEvents<
	Billing extends { options: SenlyOptions },
	Only extends string = AllWebhookEvents<Billing["options"]>["type"],
> = Extract<AllWebhookEvents<Billing["options"]>, { type: Only }>;
