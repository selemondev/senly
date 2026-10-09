import type { StudioRequest, StudioResponse } from "@senly/studio/runtime";

// `never[]` accepts every listener shape the router registers; `emit` supplies the matching arguments.
type Listener = (...args: never[]) => void;

const createEmitter = () => {
	const listeners = new Map<string, Set<Listener>>();
	return {
		on(event: string, listener: Listener): void {
			const set = listeners.get(event) ?? new Set();
			set.add(listener);
			listeners.set(event, set);
		},
		off(event: string, listener: Listener): void {
			listeners.get(event)?.delete(listener);
		},
		emit(event: string, ...args: unknown[]): void {
			for (const listener of listeners.get(event) ?? []) {
				(listener as (...values: unknown[]) => void)(...args);
			}
		},
	};
};

type WorkerRequest = StudioRequest & { close(): void };

/**
 * An IncomingMessage stand-in. The body is already whole, so it is delivered once a reader subscribes to
 * `end`, which keeps it from being lost when the router awaits something before reading.
 */
export const createWorkerRequest = (input: {
	method: string;
	url: string;
	headers: Record<string, string>;
	body: Uint8Array | null;
}): WorkerRequest => {
	const emitter = createEmitter();
	let delivered = false;
	let closed = false;
	const deliver = (): void => {
		if (delivered) return;
		delivered = true;
		queueMicrotask(() => {
			if (input.body !== null && input.body.byteLength > 0)
				emitter.emit("data", input.body);
			emitter.emit("end");
		});
	};
	const request: WorkerRequest = {
		method: input.method,
		url: input.url,
		headers: input.headers,
		on(event: string, listener: Listener) {
			emitter.on(event, listener);
			if (event === "end") deliver();
			return request;
		},
		close() {
			if (closed) return;
			closed = true;
			emitter.emit("close");
		},
	};
	return request;
};

type ResponseSink = {
	head(status: number, headers: Array<[string, string]>): void;
	chunk(data: Uint8Array): void;
	end(): void;
};

export type WorkerResponse = StudioResponse & {
	readonly headersSent: boolean;
	/** The page dropped the request: later writes are discarded and `close` fires without `finish`. */
	abort(): void;
};

const encoder = new TextEncoder();

/** A ServerResponse stand-in that forwards the head, each chunk and the end to `sink`. */
export const createWorkerResponse = (sink: ResponseSink): WorkerResponse => {
	const emitter = createEmitter();
	const headers = new Map<string, string>();
	let headersSent = false;
	let ended = false;
	let finished = false;
	let closed = false;

	const setHeader = (
		name: string,
		value: string | number | readonly string[],
	): void => {
		headers.set(
			name.toLowerCase(),
			typeof value === "object" ? value.join(", ") : String(value),
		);
	};
	const sendHead = (): void => {
		if (headersSent) return;
		headersSent = true;
		if (!closed) sink.head(response.statusCode, [...headers]);
	};
	const close = (): void => {
		if (closed) return;
		closed = true;
		emitter.emit("close");
	};

	const response: WorkerResponse = {
		statusCode: 200,
		get headersSent() {
			return headersSent;
		},
		get writableFinished() {
			return finished;
		},
		writeHead(status, extra) {
			response.statusCode = status;
			for (const [name, value] of Object.entries(extra ?? {}))
				setHeader(name, value);
			sendHead();
			return response;
		},
		setHeader(name, value) {
			setHeader(name, value);
			return response;
		},
		flushHeaders() {
			sendHead();
		},
		write(chunk) {
			if (ended || closed) return false;
			sendHead();
			const data =
				typeof chunk === "string" ? encoder.encode(chunk) : chunk.slice();
			if (data.byteLength > 0) sink.chunk(data);
			return true;
		},
		end(chunk) {
			if (ended) return response;
			if (chunk !== undefined) response.write(chunk);
			ended = true;
			sendHead();
			if (closed) return response;
			sink.end();
			finished = true;
			emitter.emit("finish");
			close();
			return response;
		},
		on(event, listener) {
			emitter.on(event, listener);
			return response;
		},
		off(event, listener) {
			emitter.off(event, listener);
			return response;
		},
		abort() {
			close();
		},
	};
	return response;
};
