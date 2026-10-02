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
};

// The handler is contravariant in its payload, so `never` lets every concrete job definition assign here.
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

/** Works with better-call's `use` chain and plugin mounts; typed structurally so the plugin contract doesn't import the API layer. */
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
			/** Redis counter key, per client IP; defaults to `plugin:<pluginId>`, shared across the plugin's endpoints and by every caller without a trusted IP. */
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
	/** For identity bridges that resolve or create customers outside core routes; delivery is post-commit and isolated like core hooks. */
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
	/** Rate-limit middleware per client IP; pass a core category to share platform buckets, or `{ max, window }` for a plugin-owned one. */
	rateLimit(options: SenlyPluginRateLimitOptions): PaymentMiddleware;
	events: {
		/** Validates against the declared schema, persists and publishes the event, and enqueues webhooks when declared `webhook: true`. */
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

// Loosely constrained because StrictEndpoint is contravariant in its options, so a concrete tree never extends the generic one; the runtime checks with `isStrictEndpoint`.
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
	/** Applies to this plugin's HTTP-routed endpoints only; SDK and server-scoped calls bypass it, so put must-hold invariants in the handler. */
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

// Endpoints are contravariant in their options, so the leaf is matched via `infer` and the tree structurally.
type FlattenEndpoint<T> =
	T extends StrictEndpoint<string, infer _Opts, infer _R>
		? FlattenEndpointLeaf<T>
		: T extends Record<string, unknown>
			? // The generic index-signature tree (e.g. from `SenlyAnyPlugin`) would otherwise recurse without bound.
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
