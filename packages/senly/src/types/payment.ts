import type { SENLY_BASE_ERROR_CODES } from "@senly/errors/base-error-codes";
import type { PublicLogger } from "@senly/logger";
import type { SchemaInput } from "@senly/schema/engine";
import type { StrictEndpoint } from "better-call";
import type z from "zod";
import type { ZodType } from "zod";

import type { SenlyEndpointTree } from "../api";
import type { WrappedPaymentEndpoints } from "../api/payment-endpoints";
import type { PluginNamespacesFromPlugins } from "../plugins/types";
import type { PaymentContext, TestClockResponse } from "./context";
import type { SenlyOptions } from "./init";
import type { InternalQueues } from "./queues.interface";

export type SenlyCallOptions = {
	/** Reusing a key replays the first result; omitted, each call gets a fresh one. */
	idempotencyKey?: string;
};

export type TestClockAdvanceAndWait = (
	id: string,
	input: { to: number; timeoutMs?: number },
) => Promise<TestClockResponse>;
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
	$api: WrappedPaymentEndpoints<SenlyEndpointTree>;
	/** Writes app records through the drains, redaction, sampling and enrichers set in the `logger` option. */
	logger: PublicLogger;
} & FlattenEndpoint<SenlyEndpointTree> & {
		testClocks: {
			/** Advances, then resolves once the clock is READY; throws TEST_CLOCK_ADVANCE_FAILED when it fails. Default timeout 120 s. */
			advanceAndWait: TestClockAdvanceAndWait;
		};
	} & PluginNamespacesFromPlugins<Options["plugins"]>;
