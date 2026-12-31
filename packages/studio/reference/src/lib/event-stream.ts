import type { Pairing } from "./pairing.ts";

export interface EventStreamFrame {
	id: string | null;
	event: string;
	data: string;
}

export interface ParsedEventStream {
	frames: EventStreamFrame[];
	rest: string;
}

export const parseEventStream = (text: string): ParsedEventStream => {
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
	frames: readonly EventStreamFrame[];
	received: number;
	error: string | null;
}

export const MAX_RETAINED_FRAMES = 200;

const UNWATCHED_GRACE_MS = 1_000;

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
		this.reader.cancel().catch(() => {});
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
const PLAYGROUND_PROXY_PATH = "/api/studio/reference/proxy";

const playgroundRequests = new WeakSet<RequestInit>();
const feeds = new WeakMap<Headers, EventStreamFeed>();
let playgroundAuthorization: string | null = null;
let playgroundPairing: Pairing | null = null;

export const eventStreamFeedFor = (
	headers: Headers,
): EventStreamFeed | undefined => feeds.get(headers);

export const setPlaygroundAuthorization = (value: string | null): void => {
	playgroundAuthorization = value;
};

export const setPlaygroundConnector = (pairing: Pairing | null): void => {
	playgroundPairing = pairing;
};

export const playgroundProxyUrl = (
	input: RequestInfo | URL,
	pairing: Pairing | null,
	isDev: boolean = import.meta.env.DEV,
): RequestInfo | URL => {
	if (pairing === null) return input;
	const targetUrl =
		input instanceof URL
			? input.href
			: input instanceof Request
				? input.url
				: input;
	const base =
		pairing.port === null || isDev ? "" : `http://127.0.0.1:${pairing.port}`;
	return `${base}${PLAYGROUND_PROXY_PATH}?url=${encodeURIComponent(targetUrl)}`;
};

export const playgroundFetchOptions = {
	requestTimeout: false,
	onRequestInit: (init: RequestInit): RequestInit => {
		const headers = new Headers(init.headers);
		if (playgroundAuthorization !== null && !headers.has("authorization")) {
			headers.set("authorization", playgroundAuthorization);
		}
		if (playgroundPairing !== null && !headers.has("x-studio-token")) {
			headers.set("x-studio-token", playgroundPairing.token);
		}
		const sent = { ...init, headers };
		playgroundRequests.add(sent);
		return sent;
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

	const proxiedInput = playgroundProxyUrl(input, playgroundPairing);
	let response: Response;
	try {
		response = await underlying(proxiedInput, {
			...init,
			signal: controller.signal,
		});
	} catch (error) {
		window.clearTimeout(timer);
		throw error;
	}
	const mediaType = response.headers
		.get("content-type")
		?.split(";", 1)[0]
		?.trim()
		.toLowerCase();
	if (response.body === null || mediaType !== "text/event-stream")
		return response;

	window.clearTimeout(timer);
	feeds.set(response.headers, new EventStreamFeed(response.body));
	Object.defineProperty(response, "arrayBuffer", {
		value: () => Promise.resolve(new ArrayBuffer(0)),
	});
	return response;
};

export const installPlaygroundFetch = (): void => {
	const underlying = window.fetch.bind(window);
	const wrapped = (
		input: RequestInfo | URL,
		init?: RequestInit,
	): Promise<Response> =>
		init !== undefined && playgroundRequests.has(init)
			? fetchForPlayground(underlying, input, init)
			: underlying(input, init);
	window.fetch = Object.assign(wrapped, underlying);
};
