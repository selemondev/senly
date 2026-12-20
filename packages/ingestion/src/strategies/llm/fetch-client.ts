export type Fetch = (
	input: string | URL | Request,
	init?: RequestInit,
) => Promise<Response>;

/** A Stainless-generated SDK client, such as OpenAI's or Anthropic's, that takes a `fetch` through `withOptions`. */
export interface FetchClient {
	withOptions(options: { fetch: Fetch }): object;
}

export interface MeteredRequest {
	init: RequestInit | undefined;
	read: (data: string) => void;
}

export type RequestMeter = (
	path: string,
	init: RequestInit | undefined,
) => MeteredRequest | undefined;

const postedPath = (
	input: string | URL | Request,
	init: RequestInit | undefined,
) => {
	const method =
		init?.method ?? (input instanceof Request ? input.method : "GET");
	if (method.toUpperCase() !== "POST") return undefined;
	return new URL(input instanceof Request ? input.url : String(input)).pathname;
};

const eventData = (read: (data: string) => void) => {
	const decoder = new TextDecoder();
	let buffer = "";
	const emitLine = (line: string) => {
		if (line.startsWith("data:")) read(line.slice(5).trim());
	};
	return new TransformStream<Uint8Array, Uint8Array>({
		transform: (chunk, controller) => {
			const lines = (buffer + decoder.decode(chunk, { stream: true })).split(
				"\n",
			);
			buffer = lines.pop() ?? "";
			for (const line of lines) emitLine(line);
			controller.enqueue(chunk);
		},
		flush: () => {
			const trailing = buffer + decoder.decode();
			buffer = "";
			for (const line of trailing.split("\n")) emitLine(line);
		},
	});
};

const baseFetch = (client: FetchClient): Fetch => {
	if ("fetch" in client && client.fetch instanceof Function) {
		const own = client.fetch;
		// SAFETY: Stainless clients keep the fetch they send requests with in `fetch`.
		return own.bind(client) as Fetch;
	}
	return globalThis.fetch;
};

export const meterFetchClient = <Client extends FetchClient>(
	client: Client,
	meter: RequestMeter,
): Client => {
	const send = baseFetch(client);
	const fetch: Fetch = async (input, init) => {
		const path = postedPath(input, init);
		const request = path === undefined ? undefined : meter(path, init);
		const response = await send(input, request?.init ?? init);
		if (!request || !response.ok || !response.body) return response;
		const type = response.headers.get("content-type") ?? "";
		if (type.includes("text/event-stream")) {
			return new Response(response.body.pipeThrough(eventData(request.read)), {
				status: response.status,
				statusText: response.statusText,
				headers: response.headers,
			});
		}
		if (type.includes("application/json"))
			request.read(await response.clone().text());
		return response;
	};
	// SAFETY: Stainless `withOptions` returns a client of the same class.
	return client.withOptions({ fetch }) as Client;
};
