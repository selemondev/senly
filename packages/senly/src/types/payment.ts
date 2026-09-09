import type { SENLY_BASE_ERROR_CODES } from "@senly/errors/base-error-codes";
import type { PublicLogger } from "@senly/logger";
import type { SchemaInput } from "@senly/schema/engine";
import type { StrictEndpoint } from "better-call";
import type z from "zod";
import type { ZodType } from "zod";

import type { createEndpointTree } from "../api";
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
	logger: PublicLogger;
} & FlattenEndpoint<ReturnType<typeof createEndpointTree>> &
	PluginNamespacesFromPlugins<Options["plugins"]>;
