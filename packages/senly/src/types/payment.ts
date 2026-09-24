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
	 * The table set for the pinned version, resolved synchronously so the CLI can
	 * introspect it under `SENLY_INTROSPECT` without booting Redis or the database.
	 */
	$schema: SchemaInput;
	/**
	 * The unflattened endpoint tree. Unlike the top-level callables, which forward only
	 * `body`/`query`, these take `{ body, query, params, headers }`, so they can address `:id` routes.
	 */
	$api: WrappedPaymentEndpoints<SenlyEndpointTree>;
	logger: PublicLogger;
} & FlattenEndpoint<SenlyEndpointTree> &
	PluginNamespacesFromPlugins<Options["plugins"]>;
