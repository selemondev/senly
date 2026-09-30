import type { EndpointOptions, StrictEndpoint } from "better-call";
import type { JobsOptions } from "bullmq";

import type { PaymentMiddleware } from "../api";
import type { SenlyRuntimeEvents } from "../runtime/events";
import type { InternalAdapter } from "../types/context";
import type { DBAdapter } from "../types/db/adapter";
import type { SenlyOptions } from "../types/init";
import type { EmailJobData } from "../types/queues.interface";
import type { RateLimitCategory } from "../types/redis";
import type { StandardSchemaV1 } from "../types/standard-schema-spec";

export interface SenlyPluginEndpointTree {
	[key: string]:
		| StrictEndpoint<string, EndpointOptions, unknown>
		| SenlyPluginEndpointTree;
}

export type SenlyPluginEndpointScope = "rpc" | "server" | "http";

// STRUCTURAL: the erased view of another plugin's server-scoped endpoint,
// resolved by string namespace through `SenlyEndpointRegistry`, whose callers
// supply the concrete tree type themselves. Neither the argument nor the
// result belongs to the host: both are whatever the owning plugin's own
// body/query schema decodes to, and better-call's StrictEndpoint is
// contravariant in its options, so the generic endpoint type cannot stand in
// for a concrete one here either.
export type SenlyWrappedEndpoint = {
	(data?: unknown): Promise<unknown>;
	path?: string | undefined;
	options?: EndpointOptions | undefined;
};

export interface SenlyWrappedEndpointTree {
	[key: string]: SenlyWrappedEndpoint | SenlyWrappedEndpointTree;
}

// STRUCTURAL: this is the parse boundary itself. A Zod/Valibot-style `parse`
// accepts any value by contract — the named domain type is its `Output` — so
// the input side has nothing narrower to name.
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
};

// Payload is contravariant in the handler, so the map's value type uses
// `never` — every concrete SenlyPluginJobDefinition<P> is assignable to it.
export type SenlyAnyPluginJobDefinition = {
	handler: (payload: never, ctx: SenlyPluginContext) => void | Promise<void>;
	options?: JobsOptions | undefined;
};

export type SenlyPluginJobMap = Record<string, SenlyAnyPluginJobDefinition>;

export type SenlyPluginSchema = {
	tables?: Record<string, unknown>;
};

export interface SenlyEndpointRegistry {
	register(namespace: string, endpoints: SenlyWrappedEndpointTree): void;
	get<T = SenlyWrappedEndpointTree>(namespace: string): T | null;
	require<T = SenlyWrappedEndpointTree>(namespace: string): T;
	has(namespace: string): boolean;
}

export interface SenlyPluginLogger {
	set(context: Record<string, unknown>): void;
	debug(message: string, ...args: unknown[]): void;
	info(message: string, ...args: unknown[]): void;
	warn(message: string, ...args: unknown[]): void;
	error(message: string, ...args: unknown[]): void;
}

/**
 * Middleware compatible with better-call's `use` chain and with plugin
 * `middlewares` mounts. Structurally typed to avoid a value-level dependency
 * on the API layer from the plugin contract.
 */
export type SenlyPluginMiddleware = (
	context: never,
) => Promise<unknown> | unknown;

export type SenlyPluginMiddlewareMount = {
	/** Exact path (`"/xero/sync"`) or prefix wildcard (`"/xero/*"`). */
	path: string;
	middleware: SenlyPluginMiddleware;
};

export type SenlyPluginRateLimitOptions =
	| RateLimitCategory
	| {
			/** Requests allowed per window. */
			max: number;
			/** Window length in seconds. */
			window: number;
			/**
			 * Redis key for the counter, counted per client IP like core limits.
			 * Defaults to `plugin:<pluginId>`, so each client shares one bucket
			 * across the plugin's endpoints; pass a custom key for per-endpoint
			 * buckets. Without a trusted client IP, every caller shares the bucket.
			 */
			key?: string | undefined;
	  };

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
	onInvoicePaid(
		event: { invoiceId: string },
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
	version: string;
	options: SenlyOptions;
	adapter: DBAdapter;
	internalAdapter: InternalAdapter;
	runtimeEvents: SenlyRuntimeEvents;
	/**
	 * Identity bridges use these notifications when they resolve or create a
	 * customer outside the core customer routes. Delivery remains post-commit
	 * and isolated exactly like core-originated lifecycle hooks.
	 */
	lifecycle: {
		customerResolved(event: {
			customerId: string;
			authSubjectId?: string;
		}): Promise<void>;
		customerCreated(event: { customerId: string }): Promise<void>;
	};
	/** Server-scoped endpoints of other plugins, callable by namespace. */
	endpoints: SenlyEndpointRegistry;
	logger: SenlyPluginLogger;
	/**
	 * Build a rate-limit middleware for this plugin's endpoints, counted per client
	 * IP from `trustedIpHeaders` and shared by every caller when no trusted IP
	 * resolves. Pass a core category (`"read"`, `"billing"`, …) to share the
	 * platform buckets, or a custom `{ max, window }` for a plugin-owned bucket.
	 */
	rateLimit(options: SenlyPluginRateLimitOptions): PaymentMiddleware;
	events: {
		/**
		 * Emit one of this plugin's declared events: validates the payload
		 * against the event's schema, persists an event record, publishes it on
		 * the runtime bus, and — when the declaration is `webhook: true` —
		 * enqueues webhook deliveries, exactly like a core event.
		 */
		emit(
			name: string,
			data: Record<string, unknown>,
			options?: SenlyPluginEventEmitOptions,
		): Promise<unknown>;
	};
	jobs: {
		/** Enqueue one of this plugin's declared jobs onto its own queue. */
		enqueue(
			name: string,
			payload: unknown,
			options?: JobsOptions,
		): Promise<unknown>;
	};
	email: {
		enqueue(data: EmailJobData): Promise<unknown>;
	};
};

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

// Endpoint trees are constrained loosely (`Record<string, unknown>`) rather
// than to SenlyPluginEndpointTree: StrictEndpoint is contravariant in its
// options, so a concrete endpoint tree never extends the generic tree. The
// runtime narrows values with `isStrictEndpoint` instead.
export type SenlyPlugin<
	Id extends string = string,
	Endpoints extends Record<string, unknown> = Record<string, unknown>,
	Events extends SenlyPluginEvents = SenlyPluginEvents,
> = {
	id: Id;
	version?: SenlyPluginVersion | undefined;
	schema?: SenlyPluginSchema | undefined;
	events?: Events | undefined;
	endpoints?: ((ctx: SenlyPluginContext) => Endpoints) | undefined;
	/**
	 * Applied to this plugin's own HTTP-routed endpoints by path match.
	 * HTTP-only: in-process SDK calls (`billing.<namespace>.*`) and
	 * server-scoped endpoint calls are trusted and bypass these mounts —
	 * put invariants that must always hold in the endpoint handler or its
	 * `use` chain instead.
	 */
	middlewares?: SenlyPluginMiddlewareMount[] | undefined;
	jobs?: ((ctx: SenlyPluginContext) => SenlyPluginJobMap) | undefined;
	hooks?: SenlyPluginHooks | undefined;
	init?: ((ctx: SenlyPluginContext) => void | Promise<void>) | undefined;
};

export type SenlyAnyPlugin = SenlyPlugin<
	string,
	Record<string, unknown>,
	SenlyPluginEvents
>;

export const defineSenlyPlugin = <const T extends SenlyAnyPlugin>(
	plugin: T,
): T => plugin;

export const defineSenlyEvent = <const Name extends string, Payload = unknown>(
	event: SenlyPluginEventDefinition<Name, Payload>,
): SenlyPluginEventDefinition<Name, Payload> => event;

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

// Both branches must avoid non-infer checks against the generic
// StrictEndpoint/SenlyPluginEndpointTree types: endpoints are contravariant
// in their options, so a concrete endpoint (or tree of them) never extends
// the generic form. The leaf is detected via `infer`, the tree structurally.
type FlattenEndpoint<T> =
	T extends StrictEndpoint<string, infer _Opts, infer _R>
		? FlattenEndpointLeaf<T>
		: T extends Record<string, unknown>
			? // Guard against the generic index-signature tree (e.g. from
				// `SenlyAnyPlugin`), which would otherwise recurse without bound.
				string extends keyof T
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
	// STRUCTURAL: the return type is intentionally unconstrained — StrictEndpoint
	// is contravariant in its options, so concrete endpoint trees do not extend
	// the generic SenlyPluginEndpointTree. This pattern only has to recognize
	// that a plugin declares endpoints; `PluginEndpointsFor` infers the real
	// tree afterwards.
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
