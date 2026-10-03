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

type OmitNever<T> = {
	[K in keyof T as T[K] extends never ? never : K]: T[K];
};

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

// Flat calls never forward params, so `:param` routes are omitted; `$api` reaches them.
type FlattenEndpoint<T> =
	T extends StrictEndpoint<infer P, infer Opts, infer R>
		? P extends `${string}:${string}`
			? never
			: Opts extends { body: infer B }
				? (data: CallInput<B>, options?: SenlyCallOptions) => Promise<R>
				: Opts extends { query: infer Q }
					? (data?: CallInput<Q>) => Promise<R>
					: () => Promise<R>
		: T extends Record<string, unknown>
			? OmitNever<{ [K in keyof T]: FlattenEndpoint<T[K]> }>
			: T;
export type Payment<Options extends SenlyOptions = SenlyOptions> = {
	handler: (request: Request) => Promise<Response>;
	options: Options;
	$ERROR_CODES: typeof SENLY_BASE_ERROR_CODES;
	$context: Promise<PaymentContext<Options>>;
	$queues: Promise<InternalQueues | undefined>;
	/** The pinned table set, resolved synchronously so the CLI can introspect it without booting Redis or the database. */
	$schema: SchemaInput;
	/** The unflattened endpoint tree; takes `{ body, query, params, headers }`, so it can reach `:id` routes. */
	$api: WrappedPaymentEndpoints<SenlyEndpointTree>;
	logger: PublicLogger;
} & FlattenEndpoint<SenlyEndpointTree> &
	PluginNamespacesFromPlugins<Options["plugins"]>;
