export interface SseMessage {
	event: string;
	data: string;
	id?: string;
}

export interface SseParser {
	push(chunk: string): SseMessage[];
	readonly lastEventId: string | undefined;
}

export const createSseParser = (): SseParser => {
	let buffer = "";
	let started = false;
	let event = "";
	let data: string[] = [];
	let id: string | undefined;
	let lastEventId: string | undefined;

	const dispatch = (messages: SseMessage[]): void => {
		lastEventId = id;
		if (data.length > 0) {
			const message: SseMessage = {
				event: event || "message",
				data: data.join("\n"),
			};
			if (lastEventId !== undefined) message.id = lastEventId;
			messages.push(message);
		}
		event = "";
		data = [];
	};

	return {
		get lastEventId() {
			return lastEventId;
		},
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
