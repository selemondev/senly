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
import { isAPIErrorWithHeaders } from "../utils/is-api-error";

interface EndpointTree {
	[key: string]:
		| Omit<PaymentEndpoint<string, EndpointOptions, unknown>, "wrap">
		| EndpointTree;
}

type WrappedPaymentEndpoint = {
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

export const toPaymentEndpoints = <E extends EndpointTree>(
	endpoints: E,
	ctx:
		| PaymentContext
		| Promise<PaymentContext>
		| (() => Promise<PaymentContext>),
): WrappedPaymentEndpoints<E> => {
	const api = {} as WrappedPaymentEndpoints<E>;

	for (const [key, value] of Object.entries(endpoints)) {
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
				const paymentContext = await (typeof ctx === "function" ? ctx() : ctx);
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

					const result = (await runWithEndpointContext(internalContext, () =>
						endpoint(internalContext as never),
					).catch((cause: unknown) => {
						if (isAPIErrorWithHeaders(cause)) {
							return {
								response: cause,
								status: cause.statusCode,
								headers: cause.headers ? new Headers(cause.headers) : null,
							};
						}
						throw cause;
					})) as {
						headers: Headers;
						response: unknown;
						status: number;
					};

					if (result instanceof Response) {
						return result;
					}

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
		api[key as keyof E] =
			wrappedEndpoint as WrappedPaymentEndpoints<E>[keyof E];
	}

	return api;
};
