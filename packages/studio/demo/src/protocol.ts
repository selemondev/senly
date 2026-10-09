/** Any 43-char base64url string passes the UI's pairing check; this one reads as what it is. */
export const DEMO_TOKEN = "senly-studio-docs-demo-in-browser-connector";

/** The connector port the UI and the reference pair with; the fetch shim answers every port in the range. */
export const DEMO_PORT = 4983;

export const DEMO_APP_NAME = "Senly demo";

export const DEMO_DATA_URL = "/studio/data/fixture.tar.gz";

/**
 * The demo instance's `baseURL`, which the reference shows as the server URL. The host is a reserved example
 * domain; the shim answers it from the worker, so the playground's Send never leaves the tab.
 */
export const DEMO_API_ORIGIN = "https://billing.example.com";

export const PARENT_MESSAGE_SOURCE = "senly-studio-demo";

/** Posted to `window.parent` when the demo runs inside a same-origin iframe. */
export type ParentMessage =
	| { source: typeof PARENT_MESSAGE_SOURCE; state: "loading"; progress: number }
	| { source: typeof PARENT_MESSAGE_SOURCE; state: "ready" }
	| { source: typeof PARENT_MESSAGE_SOURCE; state: "error"; message: string };

export type BootTimings = {
	downloadMs: number;
	databaseMs: number;
	senlyMs: number;
	totalMs: number;
	downloadedBytes: number;
};

/** Worker → page on the control port; a page that connects late gets the latest state first. */
export type BootMessage =
	| { type: "boot"; state: "loading"; progress: number }
	| { type: "boot"; state: "ready"; timings: BootTimings }
	| { type: "boot"; state: "error"; message: string };

/** Page → worker on the control port. The response streams back over `port`. */
export type RequestMessage = {
	type: "request";
	/** `studio` is the connector router; `api` is the instance's billing API at DEMO_API_ORIGIN. */
	target: "studio" | "api";
	method: string;
	url: string;
	headers: Record<string, string>;
	body: Uint8Array<ArrayBuffer> | null;
	port: MessagePort;
};

/** Worker → page on a request's own port. */
export type ResponseMessage =
	| { type: "head"; status: number; headers: Array<[string, string]> }
	| { type: "chunk"; data: Uint8Array }
	| { type: "end" }
	| { type: "error"; message: string };

/** Page → worker on a request's own port, when the page drops the request. */
export type AbortMessage = { type: "abort" };
