import type { StudioRequest, StudioResponse } from "@senly/studio/runtime";

type DataListener = (chunk: Uint8Array) => void;
// STRUCTURAL: matches StudioRequest lifecycle listener signature for end/error/close events.
type LifecycleListener = (...args: unknown[]) => void;

const createLifecycleEmitter = () => {
	const listeners = new Map<string, Set<LifecycleListener>>();
	return {
		on(event: string, listener: LifecycleListener): void {
			const set = listeners.get(event) ?? new Set();
			set.add(listener);
			listeners.set(event, set);
		},
		off(event: string, listener: LifecycleListener): void {
			listeners.get(event)?.delete(listener);
		},
		emit(event: string): void {
			for (const listener of listeners.get(event) ?? []) {
				listener();
			}
		},
	};
};

type WorkerRequest = StudioRequest & { close(): void };

export const createWorkerRequest = (input: {
	method: string;
	url: string;
	headers: Record<string, string>;
	body: Uint8Array | null;
}): WorkerRequest => {
	const dataListeners = new Set<DataListener>();
	const emitter = createLifecycleEmitter();
	let delivered = false;
	let closed = false;
	const deliver = (): void => {
		if (delivered) return;
		delivered = true;
		queueMicrotask(() => {
			if (input.body !== null && input.body.byteLength > 0) {
				for (const listener of dataListeners) {
					listener(input.body);
				}
			}
			emitter.emit("end");
		});
	};
	function on(event: "data", listener: DataListener): WorkerRequest;
	function on(
		event: "end" | "error" | "close",
		listener: LifecycleListener,
	): WorkerRequest;
	function on(
		event: "data" | "end" | "error" | "close",
		listener: DataListener | LifecycleListener,
	): WorkerRequest {
		if (event === "data") {
			// SAFETY: The "data" overload constrains listener to DataListener.
			dataListeners.add(listener as DataListener);
		} else {
			// SAFETY: Non-"data" overloads constrain listener to LifecycleListener.
			emitter.on(event, listener as LifecycleListener);
			if (event === "end") deliver();
		}
		return request;
	}
	const request: WorkerRequest = {
		method: input.method,
		url: input.url,
		headers: input.headers,
		on,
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
	abort(): void;
};

const encoder = new TextEncoder();

export const createWorkerResponse = (sink: ResponseSink): WorkerResponse => {
	const emitter = createLifecycleEmitter();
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
			Array.isArray(value) ? value.join(", ") : String(value),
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
				chunk instanceof Uint8Array ? chunk.slice() : encoder.encode(chunk);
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
