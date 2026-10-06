export interface SseMessage {
	event: string;
	data: string;
	id?: string;
}

export interface SseParser {
	/** Feeds a decoded chunk and returns the messages it completed, in order. */
	push(chunk: string): SseMessage[];
}

/** Incremental `text/event-stream` parser following the WHATWG event stream rules. */
export const createSseParser = (): SseParser => {
	let buffer = "";
	let started = false;
	let event = "";
	let data: string[] = [];
	let id: string | undefined;

	const dispatch = (messages: SseMessage[]): void => {
		// A frame without data (only an event or id line) is not delivered.
		if (data.length > 0) {
			const message: SseMessage = {
				event: event || "message",
				data: data.join("\n"),
			};
			if (id !== undefined) message.id = id;
			messages.push(message);
		}
		event = "";
		data = [];
	};

	return {
		push: (chunk) => {
			buffer += chunk;
			if (!started && buffer.length > 0) {
				started = true;
				if (buffer.startsWith("\uFEFF")) buffer = buffer.slice(1);
			}
			const messages: SseMessage[] = [];
			for (;;) {
				const end = buffer.search(/\r\n|\r|\n/);
				if (end === -1) break;
				// A trailing CR may be the first half of a CRLF still in flight.
				if (buffer[end] === "\r" && end === buffer.length - 1) break;
				const line = buffer.slice(0, end);
				buffer = buffer.slice(end + (buffer.startsWith("\r\n", end) ? 2 : 1));

				if (line === "") {
					dispatch(messages);
					continue;
				}
				if (line.startsWith(":")) continue;
				const colon = line.indexOf(":");
				const field = colon === -1 ? line : line.slice(0, colon);
				let value = colon === -1 ? "" : line.slice(colon + 1);
				if (value.startsWith(" ")) value = value.slice(1);
				if (field === "event") event = value;
				else if (field === "data") data.push(value);
				else if (field === "id" && !value.includes("\0")) id = value;
			}
			return messages;
		},
	};
};
