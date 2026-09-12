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

type FlattenEndpoint<T> =
	T extends StrictEndpoint<string, infer Opts, infer R>
		? Opts extends { body: infer B }
			? (data: B extends ZodType ? z.infer<B> : B) => Promise<R>
			: Opts extends { query: infer Q }
				? (data?: Q extends ZodType ? z.infer<Q> : Q) => Promise<R>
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
	/**
	 * The resolved database schema (table set) for this instance's pinned
	 * version — the single source of truth the CLI introspects to generate
	 * migrations (`senly generate --instance <file>`). Resolved synchronously at
	 * construction from `options.version`, so it is readable under
	 * `SENLY_INTROSPECT` without booting Redis or the database.
	 */
	$schema: SchemaInput;
	/**
	 * The endpoint tree exactly as the HTTP router serves it: every route's
	 * own middleware chain and schemas, over this instance's context — the
	 * value `getEndpoints` builds and `wrapEndpoints` then flattens onto the
	 * top level of this object.
	 *
	 * Use it when a call needs more than a body: the flattened top-level
	 * callables (`senly.customers.update(...)`) forward only `body`/`query`
	 * and therefore cannot address a `:id` route. These take the full input
	 * context — `{ body, query, params, headers, asResponse }` — so
	 * `senly.$api.customers.update({ params: { id }, body })` runs the same
	 * handler `PUT /customers/:id` runs, in process.
	 */
	$api: WrappedPaymentEndpoints<SenlyEndpointTree>;
	logger: PublicLogger;
} & FlattenEndpoint<SenlyEndpointTree> &
	PluginNamespacesFromPlugins<Options["plugins"]>;
