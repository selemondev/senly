import type {
	EndpointContext,
	EndpointOptions,
	InputContext,
} from "better-call";
import { toResponse } from "better-call";
import {
	hasRequestState,
	runWithEndpointContext,
	runWithRequestState,
} from "../context";
import type { PaymentContext, RequestStateWeakMap } from "../types/context";
import { isAPIErrorWithHeaders } from "../utils/is-api-error";
import type { PaymentEndpoint } from ".";

interface EndpointTree {
	[key: string]:
		| Omit<PaymentEndpoint<string, EndpointOptions, unknown>, "wrap">
		| EndpointTree;
}

type WrappedPaymentEndpoint = {
	(
		context?: UserInputContext,
	): Promise<
		| Response
		| unknown
		| {
				headers: Headers;
				response: unknown;
				status?: number;
		  }
		| {
				response: unknown;
				status: number;
		  }
	>;
	path: string;
	options: EndpointOptions;
};

export type WrappedPaymentEndpoints<E extends EndpointTree> = {
	[K in keyof E]: E[K] extends Omit<
		PaymentEndpoint<string, EndpointOptions, unknown>,
		"wrap"
	>
		? WrappedPaymentEndpoint
		: E[K] extends EndpointTree
			? WrappedPaymentEndpoints<E[K]>
			: never;
};

type InternalContext = Partial<
	InputContext<string, EndpointOptions> &
		EndpointContext<string, EndpointOptions>
> & {
	path: string;
	asResponse?: boolean;
	context: PaymentContext & {
		returned?: unknown;
		responseHeaders?: Headers;
	};
};

type UserInputContext = Partial<
	InputContext<string, EndpointOptions> &
		EndpointContext<string, EndpointOptions>
>;

/**
 * Wraps endpoint definitions with PaymentContext injection
 * and error handling. This is the glue between the endpoint
 * tree and the runtime context.
 *
 * Endpoints already define their own middleware via `use`:
 *   use: [versionMiddleware, requestIdMiddleware, rateLimiter.create]
 *
 * This function provides:
 * - PaymentContext (internalAdapter, redis, services, logger)
 * - Error handling (ApiError → proper response, debug stacks)
 * - Response formatting (JSON, raw Response, headers)
 * - Request state isolation per call
 *
 * ```ts
 * const endpoints = createEndpoints(rateLimiters);
 * const api = toPaymentEndpoints(endpoints, PaymentContext);
 *
 * // HTTP handler
 * app.use("/v1", toNodeHandler(api));
 *
 * // Programmatic
 * const customer = await api.customers.create({
 *   body: { name: "Acme", email: "billing@acme.com" },
 *   asResponse: false,
 * });
 * ```
 */
export const toPaymentEndpoints = <E extends EndpointTree>(
	endpoints: E,
	ctx: PaymentContext | Promise<PaymentContext>,
): WrappedPaymentEndpoints<E> => {
	const api = {} as WrappedPaymentEndpoints<E>;

	for (const [key, value] of Object.entries(endpoints)) {
		// Handle nested endpoint groups (e.g. prices.tiers, checkout.sessions)
		if (typeof value === "object" && value !== null && !("path" in value)) {
			api[key as keyof E] = toPaymentEndpoints(
				value as EndpointTree,
				ctx,
			) as WrappedPaymentEndpoints<E>[keyof E];
			continue;
		}

		const endpoint = value as PaymentEndpoint<string, EndpointOptions, unknown>;

		const wrappedEndpoint: WrappedPaymentEndpoint = async (
			context?: UserInputContext,
		) => {
			const run = async () => {
				const paymentContext = await ctx;

				const internalContext: InternalContext = {
					...context,
					context: {
						...paymentContext,
						returned: undefined,
						responseHeaders: undefined,
					},
					path: endpoint.path,
					headers: context?.headers ? new Headers(context.headers) : undefined,
				};

				return runWithEndpointContext(internalContext, async () => {
					// Execute endpoint (middleware runs via better-call's `use` chain)
					internalContext.asResponse = false;
					internalContext.returnHeaders = true;
					internalContext.returnStatus = true;

					const result = (await runWithEndpointContext(internalContext, () =>
						endpoint(internalContext as never),
					).catch((e: unknown) => {
						if (isAPIErrorWithHeaders(e)) {
							return {
								response: e,
								status: e.statusCode,
								headers: e.headers ? new Headers(e.headers) : null,
							};
						}
						throw e;
					})) as {
						headers: Headers;
						response: unknown;
						status: number;
					};

					// Raw Response — return directly
					if (result instanceof Response) {
						return result;
					}

					// Throw ApiError if caller doesn't want raw response
					if (isAPIErrorWithHeaders(result.response) && !context?.asResponse) {
						throw result.response;
					}

					// Format based on caller preferences
					if (context?.asResponse) {
						return toResponse(result.response, {
							headers: result.headers,
							status: result.status,
						});
					}

					if (context?.returnHeaders && context?.returnStatus) {
						return {
							headers: result.headers,
							response: result.response,
							status: result.status,
						};
					}

					if (context?.returnHeaders) {
						return {
							headers: result.headers,
							response: result.response,
						};
					}

					if (context?.returnStatus) {
						return {
							response: result.response,
							status: result.status,
						};
					}

					return result.response;
				});
			};

			// Ensure request state isolation
			if (await hasRequestState()) {
				return run();
			}

			const store: RequestStateWeakMap = new WeakMap<object, unknown>();
			return runWithRequestState(store, run);
		};

		wrappedEndpoint.path = endpoint.path;
		wrappedEndpoint.options = endpoint.options;
		api[key as keyof E] =
			wrappedEndpoint as WrappedPaymentEndpoints<E>[keyof E];
	}

	return api;
};
