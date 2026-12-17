export type StudioHeaders = Record<string, string | string[] | undefined>;

export type StudioRequest = {
	method?: string | undefined;
	url?: string | undefined;
	headers: StudioHeaders;
	on(event: "data", listener: (chunk: Uint8Array) => void): void;
	on(
		event: "end" | "error" | "close",
		listener: (...args: unknown[]) => void,
	): void;
	pause?(): void;
	destroy?(): void;
};

export type StudioResponse = {
	statusCode: number;
	readonly writableFinished: boolean;
	writeHead(
		status: number,
		headers?: Record<string, string | number | string[]>,
	): void;
	setHeader(name: string, value: string | number | readonly string[]): void;
	flushHeaders?(): void;
	write(chunk: string | Uint8Array): boolean;
	end(chunk?: string | Uint8Array): void;
	on(event: "close" | "finish", listener: () => void): void;
	off(event: "close", listener: () => void): void;
};
