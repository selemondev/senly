import { ConnectorError } from "./connector";

export type SseFrame = { id: string | null; event: string; data: unknown };

export type StreamOutcome = "closed" | { error: ConnectorError };

export type SseParser = { write(chunk: string): SseFrame[] };

export type SystemStreamHandle = {
	close(): void;
	done: Promise<StreamOutcome>;
};

export const createSseParser = (): SseParser => {
	let buffer = "";
	let id: string | null = null;
	let event = "message";
	let data: string[] = [];

	const dispatch = (): SseFrame | null => {
		if (data.length === 0) return null;
		const text = data.join("\n");
		let parsed: unknown = text;
		try {
			parsed = JSON.parse(text);
		} catch {}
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
				const value = line.slice(colon + 1).replace(/^ /, "");
				if (field === "data") data.push(value);
				else if (field === "event") event = value;
				else if (field === "id") id = value;
			}
			return frames;
		},
	};
};

export const nextBackoffMs = (attempt: number): number =>
	Math.min(250 * 2 ** attempt, 5_000);

export const appendCapped = <T>(rows: T[], row: T, cap: number): T[] =>
	rows.length >= cap
		? [...rows.slice(rows.length - cap + 1), row]
		: [...rows, row];

export const openSystemStream = (input: {
	baseUrl: string;
	token: string;
	path: string;
	query: string;
	lastEventId?: string | undefined;
	signal: AbortSignal;
	onFrame: (frame: SseFrame) => void;
	onOpen: () => void;
}): SystemStreamHandle => {
	const controller = new AbortController();
	const abort = (): void => controller.abort();
	input.signal.addEventListener("abort", abort);

	const done = (async (): Promise<StreamOutcome> => {
		try {
			const headers: HeadersInit =
				input.lastEventId === undefined
					? {
							"x-studio-token": input.token,
							accept: "text/event-stream",
						}
					: {
							"x-studio-token": input.token,
							accept: "text/event-stream",
							"last-event-id": input.lastEventId,
						};
			const response = await fetch(
				`${input.baseUrl}${input.path}${input.query === "" ? "" : `?${input.query}`}`,
				{ headers, signal: controller.signal },
			);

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
