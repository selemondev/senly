import type { SENLY_BASE_ERROR_CODES } from "@senly/errors/base-error-codes";
import type { PublicLogger } from "@senly/logger";
import type { SchemaInput } from "@senly/schema/engine";
import type { StrictEndpoint } from "better-call";
import type z from "zod";
import type { ZodType } from "zod";

import type { SenlyEndpointTree } from "../api";
import type { WrappedPaymentEndpoints } from "../api/payment-endpoints";
import type { X402ProtectOptions } from "../payments/x402/protect";
import type { PluginNamespacesFromPlugins } from "../plugins/types";
import type { PaymentContext, TestClockResponse } from "./context";
import type { SenlyOptions } from "./init";
import type { InternalQueues } from "./queues.interface";

export type SenlyCallOptions = {
	/** Key that makes a retried call replay the first result. */
	idempotencyKey?: string;
};

export type TestClockAdvanceAndWait = (
	id: string,
	input: ({ to: number } | { next_event: true }) & { timeoutMs?: number },
) => Promise<TestClockResponse>;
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
		: T extends Record<string, infer _Entry>
			? { [K in keyof T]: FlattenEndpoint<T[K]> }
			: T;
export type Payment<Options extends SenlyOptions = SenlyOptions> = {
	/** Serves one request. The second argument carries the connection: a Bun server, a Node server's `{ incoming }` env, or `{ remoteAddress }`. */
	// STRUCTURAL: runtime-supplied second fetch argument (Bun Server, Node { incoming }, Cloudflare env, or { remoteAddress }) parsed by rememberSocketAddress.
	handler: (request: Request, connection?: unknown) => Promise<Response>;
	options: Options;
	$ERROR_CODES: typeof SENLY_BASE_ERROR_CODES;
	$context: Promise<PaymentContext<Options>>;
	$queues: Promise<InternalQueues | undefined>;
	/** The table set this instance uses. */
	$schema: SchemaInput;
	$api: WrappedPaymentEndpoints<SenlyEndpointTree>;
	logger: PublicLogger;
	/** Stops this instance's workers once their active jobs finish, then closes its queues and flushes its logs. */
	close: () => Promise<void>;
} & FlattenEndpoint<SenlyEndpointTree> & {
		testClocks: {
			/** Advances the clock to `to`, or to its next billing event with `next_event: true`, and resolves once it is READY; throws TEST_CLOCK_ADVANCE_FAILED when the advance fails or its job is lost, and TEST_CLOCK_WAIT_TIMEOUT when the clock is still advancing after `timeoutMs`. */
			advanceAndWait: TestClockAdvanceAndWait;
		};
		x402: {
			/** Wraps a route handler so each request pays the price over x402 before the handler's response is returned. */
			protect: (
				options: X402ProtectOptions,
			) => (request: Request) => Promise<Response>;
		};
	} & PluginNamespacesFromPlugins<Options["plugins"]>;
