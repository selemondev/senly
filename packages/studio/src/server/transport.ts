export type StudioHeaders = Record<string, string | string[] | undefined>;

export type StudioRequest = {
	method?: string | undefined;
	url?: string | undefined;
	headers: StudioHeaders;
	on(event: "data", listener: (chunk: Uint8Array) => void): unknown;
	on(
		event: "end" | "error" | "close",
		listener: (...args: unknown[]) => void,
	): unknown;
	pause?(): unknown;
	destroy?(): unknown;
};

export type StudioResponse = {
	statusCode: number;
	readonly writableFinished: boolean;
	writeHead(
		status: number,
		headers?: Record<string, string | number | string[]>,
	): unknown;
	setHeader(name: string, value: string | number | readonly string[]): unknown;
	flushHeaders?(): unknown;
	write(chunk: string | Uint8Array): boolean;
	end(chunk?: string | Uint8Array): unknown;
	on(event: "close" | "finish", listener: () => void): unknown;
	off(event: "close", listener: () => void): unknown;
};
