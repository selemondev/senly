import { AsyncLocalStorage } from "node:async_hooks";

import { eventData } from "./event-data";
import { observeStream } from "./observe-stream";
import { meteredClients, type StartUsage, type UsageCall } from "./usage";
import { isMethod, isRecord } from "./validation";

export type Fetch = (
	input: string | URL | Request,
	init?: RequestInit | undefined,
) => Promise<Response>;

/** A Stainless-generated SDK client, such as OpenAI's or Anthropic's, that takes a `fetch` through `withOptions`. */
export interface FetchClient {
	withOptions(options: { fetch: Fetch }): object;
}

export interface MeteredRequest {
	init: RequestInit | undefined;
	read(data: string): void | Promise<void>;
	end?(): void;
}

export type RequestMeter = (
	method: string,
	path: string,
	init: RequestInit | undefined,
	call: UsageCall,
	origin: string,
) => MeteredRequest | undefined;

const baseFetch = (client: FetchClient): Fetch => {
	if ("fetch" in client && isMethod(client.fetch)) {
		const own = client.fetch;
		// SAFETY: Stainless clients keep the fetch they send requests with in `fetch`.
		return own.bind(client) as Fetch;
	}
	return globalThis.fetch;
};

interface RequestScope {
	readonly fetch: Fetch;
	readonly call: UsageCall;
	streaming: boolean;
}

const requests = new AsyncLocalStorage<RequestScope>();

function trackRequests(
	client: FetchClient,
	fetch: Fetch,
	start: StartUsage,
	meter: RequestMeter,
) {
	if (!("request" in client) || !isMethod(client.request)) return;
	const clone = client.withOptions.bind(client);
	Object.defineProperty(client, "withOptions", {
		configurable: true,
		writable: true,
		value(options: Parameters<FetchClient["withOptions"]>[0]) {
			const next = clone(options);
			if (
				next === client ||
				!("withOptions" in next) ||
				!isMethod(next.withOptions)
			)
				return next;
			// SAFETY: withOptions on both supported SDKs returns another instance of the same client.
			const copy = next as FetchClient;
			if ("fetch" in copy && copy.fetch !== fetch)
				return meterFetchClient(copy, start, meter);
			trackRequests(copy, fetch, start, meter);
			meteredClients.add(copy);
			return copy;
		},
	});
	const request = client.request.bind(client);
	Object.defineProperty(client, "request", {
		configurable: true,
		writable: true,
		value(...args: never[]) {
			const scope: RequestScope = { fetch, call: start(), streaming: false };
			const release = () => {
				if (!scope.streaming) scope.call.finish();
			};
			try {
				const result: unknown = requests.run(scope, () => request(...args));
				if (
					isRecord(result) &&
					"asResponse" in result &&
					isMethod(result.asResponse)
				) {
					void Promise.resolve(result.asResponse()).then(release, release);
				} else release();
				return result;
			} catch (error) {
				release();
				throw error;
			}
		},
	});
}

export const meterFetchClient = <Client extends FetchClient>(
	client: Client,
	start: StartUsage,
	meter: RequestMeter,
): Client => {
	const send = baseFetch(client);
	const fetch: Fetch = async (input, init) => {
		const current = requests.getStore();
		const tracked = current?.fetch === fetch;
		const scope = tracked
			? current
			: { fetch, call: start(), streaming: false };
		const { call } = scope;
		try {
			const method =
				init?.method ?? (input instanceof Request ? input.method : "GET");
			const url = new URL(input instanceof Request ? input.url : String(input));
			const request = meter(
				method.toUpperCase(),
				url.pathname,
				init,
				call,
				url.origin,
			);
			const response = await send(input, request?.init ?? init);
			if (!request || !response.ok || !response.body) return response;
			const type = response.headers.get("content-type")?.toLowerCase() ?? "";
			const complete = () => (request.end ? request.end() : call.missing());
			if (type.includes("text/event-stream")) {
				let pending: void | Promise<void>;
				const decoder = eventData((data) => {
					pending = pending
						? pending.then(() => request.read(data))
						: request.read(data);
				});
				const body = observeStream(
					response.body,
					(chunk) => {
						decoder.push(chunk);
						return pending;
					},
					async (error) => {
						try {
							if (!error) decoder.finish();
							if (pending) await pending;
							complete();
						} finally {
							call.finish();
						}
					},
				);
				const streaming = new Response(body, {
					status: response.status,
					statusText: response.statusText,
					headers: response.headers,
				});
				scope.streaming = true;
				return streaming;
			}
			if (type.includes("application/json")) {
				try {
					await request.read(await response.clone().text());
				} catch {
					call.missing();
				}
			}
			complete();
			return response;
		} finally {
			if (!tracked && !scope.streaming) call.finish();
		}
	};
	meteredClients.add(fetch);
	// SAFETY: Stainless `withOptions` returns a client of the same class.
	const wrapped = client.withOptions({ fetch }) as Client;
	if (wrapped === client)
		throw new TypeError(
			"LLMStrategy requires withOptions to return a new client.",
		);
	trackRequests(wrapped, fetch, start, meter);
	return wrapped;
};
