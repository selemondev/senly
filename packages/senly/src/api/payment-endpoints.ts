import type {
	EndpointContext,
	EndpointOptions,
	InputContext,
} from "better-call";
import { toResponse } from "better-call";

import type { PaymentEndpoint } from ".";
import {
	hasRequestState,
	runWithEndpointContext,
	runWithRequestState,
} from "../context";
import { notServingError } from "../context/serving-gate";
import type { PaymentContext, RequestStateWeakMap } from "../types/context";
import type { DBAdapter } from "../types/db/adapter";
import type { SenlyOptions } from "../types/init";
import { isAPIErrorWithHeaders } from "../utils/is-api-error";

interface EndpointTree {
	[key: string]:
		| Omit<PaymentEndpoint<string, EndpointOptions, unknown>, "wrap">
		| EndpointTree;
}

type EndpointInvocationResult = {
	headers: Headers;
	response: unknown;
	status: number;
};

type WrappedPaymentEndpoint = {
	// STRUCTURAL: wrapped endpoints forward each underlying endpoint's own response payload or Response wrapper.
	(context?: UserInputContext): Promise<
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

export const toPaymentEndpoints = <
	E extends EndpointTree,
	O extends SenlyOptions = SenlyOptions,
>(
	endpoints: E,
	ctx:
		| PaymentContext<O>
		| Promise<PaymentContext<O>>
		| (() => Promise<PaymentContext<O>>),
): WrappedPaymentEndpoints<E> => {
	// SAFETY: populated below for every own key of endpoints with a nested WrappedPaymentEndpoints or WrappedPaymentEndpoint.
	const api = {} as WrappedPaymentEndpoints<E>;

	for (const [key, value] of Object.entries(endpoints)) {
		// SAFETY: key comes from Object.entries(endpoints), so it is a key of E.
		const entryKey = key as keyof E;
		if (value instanceof Object && !("path" in value)) {
			// SAFETY: absence of "path" identifies a nested EndpointTree whose wrapped result matches WrappedPaymentEndpoints<E>[keyof E].
			const nested = toPaymentEndpoints(
				value,
				ctx,
			) as WrappedPaymentEndpoints<E>[keyof E];
			api[entryKey] = nested;
			continue;
		}

		// SAFETY: presence of "path" identifies a PaymentEndpoint entry from EndpointTree.
		const endpoint = value as PaymentEndpoint<string, EndpointOptions, unknown>;

		const wrappedEndpoint: WrappedPaymentEndpoint = async (
			context?: UserInputContext,
		) => {
			const run = async () => {
				const rawPaymentContext = await (ctx instanceof Function ? ctx() : ctx);
				// SAFETY: DBAdapter<O> only uses O in the contravariant createSchema parameter, which wrapped endpoints never call.
				const adapter = rawPaymentContext.adapter as DBAdapter;
				const paymentContext: PaymentContext = {
					...rawPaymentContext,
					adapter,
				};
				const serving = paymentContext.serving;
				if (serving && serving.status !== "ready") {
					throw notServingError(
						serving.status === "intake" ? "intake" : serving.reason,
					);
				}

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
					internalContext.asResponse = false;
					internalContext.returnHeaders = true;
					internalContext.returnStatus = true;

					const invokeEndpoint = () => {
						// SAFETY: better-call endpoints require their route-specific InputContext; internalContext carries the runtime request context.
						return endpoint(internalContext as never);
					};
					const rawResult = await runWithEndpointContext(
						internalContext,
						invokeEndpoint,
					).catch((cause: unknown) => {
						if (isAPIErrorWithHeaders(cause)) {
							return {
								response: cause,
								status: cause.statusCode,
								headers: cause.headers ? new Headers(cause.headers) : null,
							};
						}
						throw cause;
					});

					if (rawResult instanceof Response) {
						return rawResult;
					}

					// SAFETY: returnHeaders and returnStatus are enabled on internalContext, so non-Response results carry headers, response, and status.
					const result = rawResult as EndpointInvocationResult;

					if (isAPIErrorWithHeaders(result.response) && !context?.asResponse) {
						throw result.response;
					}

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

			if (await hasRequestState()) {
				return run();
			}

			const store: RequestStateWeakMap = new WeakMap<object, unknown>();
			return runWithRequestState(store, run);
		};

		wrappedEndpoint.path = endpoint.path;
		wrappedEndpoint.options = endpoint.options;
		// SAFETY: leaf endpoint entries map to WrappedPaymentEndpoint in WrappedPaymentEndpoints<E>.
		api[entryKey] = wrappedEndpoint as WrappedPaymentEndpoints<E>[keyof E];
	}

	return api;
};
