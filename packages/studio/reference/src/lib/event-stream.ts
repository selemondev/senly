export interface EventStreamFrame {
	id: string | null;
	event: string;
	data: string;
}

export interface ParsedEventStream {
	frames: EventStreamFrame[];
	/** The unterminated tail to prepend to the next chunk. */
	rest: string;
}

/**
 * Splits server-sent-event text into complete frames, following the HTML spec's field rules.
 * Comment-only blocks such as keepalives yield no frame.
 */
export const parseEventStream = (text: string): ParsedEventStream => {
	// A trailing CR may be the first half of a CRLF split across chunks.
	const cut = text.endsWith("\r") ? text.length - 1 : text.length;
	const normalized = text.slice(0, cut).replace(/\r\n?/g, "\n");
	const blocks = normalized.split("\n\n");
	const rest = (blocks.pop() ?? "") + text.slice(cut);
	const frames: EventStreamFrame[] = [];

	for (const block of blocks) {
		let id: string | null = null;
		let event = "message";
		const data: string[] = [];
		for (const line of block.split("\n")) {
			if (line === "" || line.startsWith(":")) continue;
			const colon = line.indexOf(":");
			const field = colon === -1 ? line : line.slice(0, colon);
			let value = colon === -1 ? "" : line.slice(colon + 1);
			if (value.startsWith(" ")) value = value.slice(1);
			if (field === "data") data.push(value);
			else if (field === "event") event = value;
			else if (field === "id") id = value;
		}
		if (data.length > 0) frames.push({ id, event, data: data.join("\n") });
	}

	return { frames, rest };
};

export type EventStreamStatus = "streaming" | "stopped" | "ended" | "failed";

export interface EventStreamSnapshot {
	status: EventStreamStatus;
	/** The most recent frames, oldest first, capped at `MAX_RETAINED_FRAMES`. */
	frames: readonly EventStreamFrame[];
	received: number;
	error: string | null;
}

export const MAX_RETAINED_FRAMES = 200;

// Covers the gap between the fetch resolving and the result panel mounting, and React's StrictMode remount.
const UNWATCHED_GRACE_MS = 1_000;

/** Reads an event-stream body as it arrives; the connection closes on `stop()` or once nothing watches it. */
export class EventStreamFeed {
	private snapshot: EventStreamSnapshot = {
		status: "streaming",
		frames: [],
		received: 0,
		error: null,
	};
	private readonly listeners = new Set<() => void>();
	private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
	private cancelUnwatchedStop: (() => void) | null = null;

	constructor(body: ReadableStream<Uint8Array>) {
		this.reader = body.getReader();
		this.scheduleUnwatchedStop();
		void this.pump();
	}

	readonly getSnapshot = (): EventStreamSnapshot => this.snapshot;

	readonly subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		this.cancelUnwatchedStop?.();
		this.cancelUnwatchedStop = null;
		return () => {
			this.listeners.delete(listener);
			if (this.listeners.size === 0) this.scheduleUnwatchedStop();
		};
	};

	readonly stop = (): void => {
		if (this.snapshot.status !== "streaming") return;
		this.update({ status: "stopped" });
		this.reader.cancel().catch(() => {
			// The body already errored; the stream is closed either way.
		});
	};

	private scheduleUnwatchedStop(): void {
		const timer = setTimeout(this.stop, UNWATCHED_GRACE_MS);
		this.cancelUnwatchedStop = () => clearTimeout(timer);
	}

	private update(next: Partial<EventStreamSnapshot>): void {
		this.snapshot = { ...this.snapshot, ...next };
		for (const listener of this.listeners) listener();
	}

	private append(frames: EventStreamFrame[]): void {
		if (frames.length === 0) return;
		this.update({
			frames: [...this.snapshot.frames, ...frames].slice(-MAX_RETAINED_FRAMES),
			received: this.snapshot.received + frames.length,
		});
	}

	private async pump(): Promise<void> {
		const decoder = new TextDecoder();
		let pending = "";
		try {
			for (;;) {
				const { done, value } = await this.reader.read();
				if (this.snapshot.status !== "streaming") return;
				pending += done
					? `${decoder.decode()}\n\n`
					: decoder.decode(value, { stream: true });
				const parsed = parseEventStream(pending);
				pending = parsed.rest;
				this.append(parsed.frames);
				if (done) {
					this.update({ status: "ended" });
					return;
				}
			}
		} catch (error) {
			if (this.snapshot.status !== "streaming") return;
			this.update({
				status: "failed",
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}
}

const REQUEST_TIMEOUT_SECONDS = 10;

const playgroundRequests = new WeakSet<RequestInit>();
const feeds = new WeakMap<Headers, EventStreamFeed>();

/** The live feed behind a playground response, keyed by the `headers` object the fetcher passes through untouched. */
export const eventStreamFeedFor = (
	headers: Headers,
): EventStreamFeed | undefined => feeds.get(headers);

/**
 * Fumadocs' fetcher aborts after `requestTimeout` and awaits `arrayBuffer()`, which never settles for an open
 * event stream. These options tag its requests so the fetch wrapper below can time out only the wait for headers.
 */
export const playgroundFetchOptions = {
	requestTimeout: false,
	onRequestInit: (init: RequestInit): RequestInit => {
		playgroundRequests.add(init);
		return init;
	},
} as const;

const fetchForPlayground = async (
	underlying: typeof fetch,
	input: RequestInfo | URL,
	init: RequestInit,
): Promise<Response> => {
	const controller = new AbortController();
	const timer = window.setTimeout(() => {
		controller.abort(
			new DOMException(
				`No response within ${REQUEST_TIMEOUT_SECONDS} seconds.`,
				"TimeoutError",
			),
		);
	}, REQUEST_TIMEOUT_SECONDS * 1_000);

	let response: Response;
	try {
		response = await underlying(input, { ...init, signal: controller.signal });
	} catch (error) {
		window.clearTimeout(timer);
		throw error;
	}
	const mediaType = response.headers
		.get("content-type")
		?.split(";", 1)[0]
		?.trim()
		.toLowerCase();
	// Other bodies keep the timeout running while the fetcher buffers them, as Fumadocs' own timeout would.
	if (response.body === null || mediaType !== "text/event-stream")
		return response;

	window.clearTimeout(timer);
	feeds.set(response.headers, new EventStreamFeed(response.body));
	// The feed owns the body now; the fetcher gets an empty buffer instead of waiting for a stream that never ends.
	Object.defineProperty(response, "arrayBuffer", {
		value: () => Promise.resolve(new ArrayBuffer(0)),
	});
	return response;
};

/**
 * Fumadocs exposes no fetch hook, so this wraps `window.fetch` for requests tagged by `playgroundFetchOptions`.
 * Every other request goes straight to the fetch that was installed before, such as the demo's worker shim.
 */
export const installPlaygroundFetch = (): void => {
	const underlying = window.fetch.bind(window);
	const wrapped = (
		input: RequestInfo | URL,
		init?: RequestInit,
	): Promise<Response> =>
		init !== undefined && playgroundRequests.has(init)
			? fetchForPlayground(underlying, input, init)
			: underlying(input, init);
	// Carries over fetch's static members, which Bun's types require (`preconnect`) when the demo type-checks this file.
	window.fetch = Object.assign(wrapped, underlying);
};
