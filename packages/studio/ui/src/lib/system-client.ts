import { ConnectorError } from "./connector";

/**
 * The system lane's stream client: fetch-based SSE, never `EventSource`,
 * because the pairing token travels in a header a browser event source
 * cannot send — and never in a query string. The parser is pure string
 * work so the wire format is a fact the tests pin without a socket.
 */

/** One dispatched frame; `data` is the frame's `data:` lines, JSON-parsed. */
export type SseFrame = { id: string | null; event: string; data: unknown };

/** What `done` settles to: a deliberate or clean end, or why the tail died. */
export type StreamOutcome = "closed" | { error: ConnectorError };

/**
 * Assembles frames across chunk boundaries: a frame's fields accumulate
 * until a blank line dispatches them, `\r\n` is a legal line ending, and a
 * line opening with `:` is a keepalive the client must ignore.
 */
export const createSseParser = (): { write(chunk: string): SseFrame[] } => {
	let buffer = "";
	let id: string | null = null;
	let event = "message";
	let data: string[] = [];

	const dispatch = (): SseFrame | null => {
		// Per the SSE spec a frame with no data lines — a comment, an
		// id-only heartbeat — dispatches nothing at all.
		if (data.length === 0) return null;
		const text = data.join("\n");
		let parsed: unknown = text;
		try {
			parsed = JSON.parse(text);
		} catch {
			// The lane sends one JSON `data:` line per frame; anything else
			// is a foreign producer whose assembled text is still the payload.
		}
		const frame: SseFrame = { id, event, data: parsed };
		id = null;
		event = "message";
		data = [];
		return frame;
	};

	return {
		write: (chunk: string): SseFrame[] => {
			const frames: SseFrame[] = [];
			buffer += chunk;
			for (;;) {
				const newline = buffer.indexOf("\n");
				if (newline === -1) break;
				// The `\r` of a `\r\n` ending is not part of the line.
				const line = buffer.slice(0, newline).replace(/\r$/, "");
				buffer = buffer.slice(newline + 1);
				if (line === "") {
					const frame = dispatch();
					if (frame !== null) frames.push(frame);
					continue;
				}
				if (line.startsWith(":")) continue;
				const colon = line.indexOf(":");
				if (colon === -1) continue;
				const field = line.slice(0, colon);
				// One optional space after the colon is not part of the value.
				const value = line.slice(colon + 1).replace(/^ /, "");
				if (field === "data") data.push(value);
				else if (field === "event") event = value;
				else if (field === "id") id = value;
			}
			return frames;
		},
	};
};

/**
 * Reconnect delay: fast enough that a blip feels like a stutter, capped low
 * enough that a restarted connector is picked back up inside a minute.
 */
export const nextBackoffMs = (attempt: number): number =>
	Math.min(250 * 2 ** attempt, 5_000);

/**
 * Append for a live tail: the newest row lands at the end, the oldest falls
 * off the front once the cap is reached, and the caller always receives a
 * new array so a setState updater never mutates the list it read.
 */
export const appendCapped = <T>(rows: T[], row: T, cap: number): T[] =>
	rows.length >= cap
		? [...rows.slice(rows.length - cap + 1), row]
		: [...rows, row];

/**
 * Opens one system stream. Everything before the headers flush answers
 * json, so the error mapping mirrors the connector client's request
 * mapper; once the stream opens, its only failure mode is the connection
 * itself, and `close()` — or the caller's own signal — ends it quietly.
 */
export const openSystemStream = (input: {
	baseUrl: string;
	token: string;
	path: string;
	query: string;
	lastEventId?: string | undefined;
	signal: AbortSignal;
	onFrame: (frame: SseFrame) => void;
	onOpen: () => void;
}): { close(): void; done: Promise<StreamOutcome> } => {
	// The caller's signal and `close()` both land on this one controller:
	// whichever fires first, the stream ends the same deliberate way.
	const controller = new AbortController();
	const abort = (): void => controller.abort();
	input.signal.addEventListener("abort", abort);

	const done = (async (): Promise<StreamOutcome> => {
		try {
			const headers: Record<string, string> = {
				"x-studio-token": input.token,
				accept: "text/event-stream",
			};
			// Resumption rides a header, never the query string — a URL is
			// logged everywhere a header is not.
			if (input.lastEventId !== undefined) {
				headers["last-event-id"] = input.lastEventId;
			}
			const response = await fetch(
				`${input.baseUrl}${input.path}${input.query === "" ? "" : `?${input.query}`}`,
				{ headers, signal: controller.signal },
			);

			// The dev proxy answers 599 when the connector refused the
			// connection; in production the fetch above throws instead.
			if (import.meta.env.DEV && response.status === 599) {
				return {
					error: new ConnectorError(
						"unreachable",
						`No connector answered at ${input.baseUrl}.`,
					),
				};
			}
			if (response.status === 401) {
				return {
					error: new ConnectorError(
						"unauthorized",
						"The connector rejected the pairing token.",
						401,
					),
				};
			}
			if (response.status === 403) {
				return {
					error: new ConnectorError(
						"forbidden",
						"The connector rejected this page's origin.",
						403,
					),
				};
			}
			if (!response.ok) {
				return {
					error: new ConnectorError(
						"protocol",
						`Connector returned ${response.status} for ${input.path}.`,
						response.status,
					),
				};
			}

			input.onOpen();
			const reader = response.body?.getReader();
			if (reader === undefined) return "closed";
			const parser = createSseParser();
			const decoder = new TextDecoder();
			for (;;) {
				const chunk = await reader.read();
				if (chunk.done) return "closed";
				for (const frame of parser.write(
					decoder.decode(chunk.value, { stream: true }),
				)) {
					input.onFrame(frame);
				}
			}
		} catch {
			// An abort is how every stream ends on purpose; anything else is
			// the transport dying under a tail that had already opened.
			return controller.signal.aborted
				? "closed"
				: {
						error: new ConnectorError(
							"unreachable",
							`No connector answered at ${input.baseUrl}.`,
						),
					};
		} finally {
			input.signal.removeEventListener("abort", abort);
		}
	})();

	return {
		close: (): void => controller.abort(),
		done,
	};
};
