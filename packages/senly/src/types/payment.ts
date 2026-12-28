import type { SENLY_BASE_ERROR_CODES } from "@senly/errors/base-error-codes";
import type { PublicLogger } from "@senly/logger";
import type { SchemaInput } from "@senly/schema/engine";
import type { Currency } from "@senly/shared";
import type { StrictEndpoint } from "better-call";
import type z from "zod";
import type { ZodType } from "zod";

import type { SenlyEndpointTree } from "../api";
import type { WrappedPaymentEndpoints } from "../api/payment-endpoints";
import type { X402ProtectOptions } from "../payments/x402/protect";
import type { PluginNamespacesFromPlugins } from "../plugins/types";
import type { PublishedCurrency as Currency20261126 } from "../schemas/versions/2026-11-26/api/published-currency";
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

type PublishedData20261126<T> = [Currency] extends [T]
	? [T] extends [Currency | null | undefined]
		? Extract<T, Currency20261126 | null | undefined>
		: T
	: T extends Date | Response
		? T
		: T extends object
			? Currency extends keyof T
				? string extends keyof T
					? T
					: Pick<T, Extract<keyof T, Currency20261126>>
				: {
						[K in keyof T]: K extends "flow"
							? Exclude<T[K], "HOSTED" | "POPUP">
							: PublishedData20261126<T[K]>;
					}
			: T;

type PublishedData<T, Version> = [Version] extends ["2026-11-26"]
	? PublishedData20261126<T>
	: T;

type PathInput<P, S, Version> =
	NonNullable<CallInput<S>> extends Record<string, never>
		? PathParams<P>
		: PathParams<P> & PublishedData<CallInput<S>, Version>;
type FlattenEndpoint<T, Version> =
	T extends StrictEndpoint<infer P, infer Opts, infer R>
		? [PathParamNames<P>] extends [never]
			? Opts extends { body: infer B }
				? (
						data: PublishedData<CallInput<B>, Version>,
						options?: SenlyCallOptions,
					) => Promise<PublishedData<R, Version>>
				: Opts extends { query: infer Q }
					? (
							data?: PublishedData<CallInput<Q>, Version>,
						) => Promise<PublishedData<R, Version>>
					: () => Promise<PublishedData<R, Version>>
			: Opts extends { body: infer B }
				? (
						data: PathInput<P, B, Version>,
						options?: SenlyCallOptions,
					) => Promise<PublishedData<R, Version>>
				: Opts extends { query: infer Q }
					? (
							data: PathInput<P, Q, Version>,
						) => Promise<PublishedData<R, Version>>
					: Opts extends { method: "GET" | "DELETE" }
						? (data: PathParams<P>) => Promise<PublishedData<R, Version>>
						: (
								data: PathParams<P>,
								options?: SenlyCallOptions,
							) => Promise<PublishedData<R, Version>>
		: T extends Record<string, infer _Entry>
			? { [K in keyof T]: FlattenEndpoint<T[K], Version> }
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
} & FlattenEndpoint<SenlyEndpointTree, Options["version"]> & {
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
