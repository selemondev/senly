// Structural subsets of node's IncomingMessage and ServerResponse, so the router and lanes run on any
// transport that implements these members, node:http or an in-browser adapter alike.

export type StudioHeaders = Record<string, string | string[] | undefined>;

/** Header names are lowercase, as node delivers them. */
export type StudioRequest = {
	method?: string | undefined;
	url?: string | undefined;
	headers: StudioHeaders;
	on(event: "data", listener: (chunk: Uint8Array) => void): unknown;
	on(
		event: "end" | "error" | "close",
		listener: (...args: unknown[]) => void,
	): unknown;
	/** Stops reading an oversized body; a transport that has the whole body already can omit it. */
	pause?(): unknown;
	/** Drops the connection after an oversized body's refusal has been sent. */
	destroy?(): unknown;
};

export type StudioResponse = {
	statusCode: number;
	/** True once `end` has run and the body has been handed off; `close` before that means the client left. */
	readonly writableFinished: boolean;
	writeHead(
		status: number,
		headers?: Record<string, string | number | string[]>,
	): unknown;
	setHeader(name: string, value: string | number | readonly string[]): unknown;
	/** Sends the event-stream headers before the first frame. */
	flushHeaders?(): unknown;
	write(chunk: string | Uint8Array): boolean;
	end(chunk?: string | Uint8Array): unknown;
	/** `close` fires exactly once, after `finish` or when the client goes away. */
	on(event: "close" | "finish", listener: () => void): unknown;
	off(event: "close", listener: () => void): unknown;
};
