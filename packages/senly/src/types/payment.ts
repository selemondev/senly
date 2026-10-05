import type { SENLY_BASE_ERROR_CODES } from "@senly/errors/base-error-codes";
import type { PublicLogger } from "@senly/logger";
import type { SchemaInput } from "@senly/schema/engine";
import type { StrictEndpoint } from "better-call";
import type z from "zod";
import type { ZodType } from "zod";

import type { SenlyEndpointTree } from "../api";
import type { WrappedPaymentEndpoints } from "../api/payment-endpoints";
import type { PluginNamespacesFromPlugins } from "../plugins/types";
import type { PaymentContext } from "./context";
import type { SenlyOptions } from "./init";
import type { InternalQueues } from "./queues.interface";

export type SenlyCallOptions = {
	/** Reusing a key replays the first result; omitted, each call gets a fresh one. */
	idempotencyKey?: string;
};

// Input keys and optionality, so schema defaults are optional; coerced/preprocessed fields
// read as `unknown` on input, so those take the parsed type instead.
type FieldInput<I, O> = {
	[K in keyof I]: unknown extends I[K]
		? K extends keyof O
			? O[K]
			: I[K]
		: I[K];
};
type CallInput<S> = S extends ZodType
	? unknown extends z.input<S>
		? z.output<S>
		: FieldInput<z.input<S>, z.output<S>>
	: S;

type PathParamNames<P> = P extends `${string}:${infer Param}/${infer Rest}`
	? Param | PathParamNames<`/${Rest}`>
	: P extends `${string}:${infer Param}`
		? Param
		: never;

// `:param` segments become required string fields beside the body or query fields.
type PathParams<P> = { [K in PathParamNames<P>]: string };

type FlattenEndpoint<T> =
	T extends StrictEndpoint<infer P, infer Opts, infer R>
		? [PathParamNames<P>] extends [never]
			? Opts extends { body: infer B }
				? (data: CallInput<B>, options?: SenlyCallOptions) => Promise<R>
				: Opts extends { query: infer Q }
					? (data?: CallInput<Q>) => Promise<R>
					: () => Promise<R>
			: Opts extends { body: infer B }
				? (
						data: PathParams<P> & CallInput<B>,
						options?: SenlyCallOptions,
					) => Promise<R>
				: Opts extends { query: infer Q }
					? (data: PathParams<P> & CallInput<Q>) => Promise<R>
					: Opts extends { method: "GET" | "DELETE" }
						? (data: PathParams<P>) => Promise<R>
						: (data: PathParams<P>, options?: SenlyCallOptions) => Promise<R>
		: T extends Record<string, unknown>
			? { [K in keyof T]: FlattenEndpoint<T[K]> }
			: T;
export type Payment<Options extends SenlyOptions = SenlyOptions> = {
	handler: (request: Request) => Promise<Response>;
	options: Options;
	$ERROR_CODES: typeof SENLY_BASE_ERROR_CODES;
	$context: Promise<PaymentContext<Options>>;
	$queues: Promise<InternalQueues | undefined>;
	/** The pinned table set, resolved synchronously so the CLI can introspect it without booting Redis or the database. */
	$schema: SchemaInput;
	/** The unflattened endpoint tree; takes `{ body, query, params, headers }` for full request control. */
	$api: WrappedPaymentEndpoints<SenlyEndpointTree>;
	logger: PublicLogger;
} & FlattenEndpoint<SenlyEndpointTree> &
	PluginNamespacesFromPlugins<Options["plugins"]>;
