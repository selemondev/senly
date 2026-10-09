import "./prelude";
import type {
	AbortMessage,
	BootMessage,
	RequestMessage,
	ResponseMessage,
} from "../protocol";
import { DEMO_API_ORIGIN } from "../protocol";
import { bootDemo } from "./boot";
import type { DemoServices } from "./boot";
import { createWorkerRequest, createWorkerResponse } from "./node-io";

type Client = {
	postMessage(message: BootMessage): void;
	onmessage: ((event: MessageEvent<RequestMessage>) => void) | null;
};

const clients = new Set<Client>();
let bootState: BootMessage = { type: "boot", state: "loading", progress: 0 };

const publish = (message: BootMessage): void => {
	bootState = message;
	for (const client of clients) client.postMessage(message);
};

let lastProgress = -1;
const booted: Promise<DemoServices> = bootDemo((progress) => {
	// Whole percents are enough for a progress bar and keep the message rate low.
	const rounded = Math.floor(progress * 100) / 100;
	// Downloads still in flight keep reporting after a sibling failed; the error must stay the last word.
	if (rounded === lastProgress || bootState.state !== "loading") return;
	lastProgress = rounded;
	publish({ type: "boot", state: "loading", progress: rounded });
}).then(
	({ services, timings }) => {
		publish({ type: "boot", state: "ready", timings });
		return services;
	},
	(error: unknown) => {
		const message = error instanceof Error ? error.message : String(error);
		publish({ type: "boot", state: "error", message });
		throw error;
	},
);
// Each request reports the failure itself; this only keeps it from surfacing as unhandled.
booted.catch(() => {});

const post = (port: MessagePort, message: ResponseMessage): void => {
	if (message.type === "chunk") {
		port.postMessage(message, [message.data.buffer]);
		return;
	}
	port.postMessage(message);
};

const errorMessage = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

const serveStudio = async (
	handler: DemoServices["studio"],
	message: RequestMessage,
): Promise<void> => {
	const { port } = message;
	const request = createWorkerRequest(message);
	const response = createWorkerResponse({
		head: (status, headers) => post(port, { type: "head", status, headers }),
		chunk: (data) => post(port, { type: "chunk", data }),
		end: () => {
			post(port, { type: "end" });
			port.close();
		},
	});
	port.onmessage = (event: MessageEvent<AbortMessage>) => {
		if (event.data.type !== "abort") return;
		request.close();
		response.abort();
		port.close();
	};

	try {
		await handler(request, response);
	} catch (error) {
		if (response.headersSent) {
			response.end();
			return;
		}
		response.writeHead(500, { "content-type": "application/json" });
		response.end(
			JSON.stringify({ code: "demo_error", message: errorMessage(error) }),
		);
	}
};

const pump = async (
	port: MessagePort,
	body: ReadableStream<Uint8Array> | null,
	signal: AbortSignal,
): Promise<void> => {
	try {
		if (body !== null) {
			const reader = body.getReader();
			const cancel = (): void => void reader.cancel().catch(() => {});
			if (signal.aborted) cancel();
			else signal.addEventListener("abort", cancel, { once: true });
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				post(port, { type: "chunk", data: value.slice() });
			}
		}
		post(port, { type: "end" });
	} catch (error) {
		post(port, { type: "error", message: errorMessage(error) });
	} finally {
		port.close();
	}
};

/** Settles once the head is posted and leaves the body streaming, since an event stream never ends on its own. */
const serveApi = async (
	api: DemoServices["api"],
	message: RequestMessage,
): Promise<void> => {
	const { port } = message;
	const controller = new AbortController();
	port.onmessage = (event: MessageEvent<AbortMessage>) => {
		if (event.data.type === "abort") controller.abort();
	};
	let response: Response;
	try {
		response = await api(
			new Request(`${DEMO_API_ORIGIN}${message.url}`, {
				method: message.method,
				headers: message.headers,
				body: message.body,
				signal: controller.signal,
			}),
		);
	} catch (error) {
		post(port, { type: "error", message: errorMessage(error) });
		port.close();
		return;
	}
	post(port, {
		type: "head",
		status: response.status,
		headers: [...response.headers],
	});
	void pump(port, response.body, controller.signal);
};

const serve = async (message: RequestMessage): Promise<void> => {
	let services: DemoServices;
	try {
		services = await booted;
	} catch (error) {
		post(message.port, { type: "error", message: errorMessage(error) });
		message.port.close();
		return;
	}
	if (message.target === "api") await serveApi(services.api, message);
	else await serveStudio(services.studio, message);
};

const CANCEL_PATH = "/api/studio/database/cancel";

// One request at a time until its response is under way: the AsyncLocalStorage stand-in has a single slot, and
// PGlite a single connection. Studio's streams resolve their handler after the first frame, and API bodies are
// pumped outside the queue, so an open event stream never blocks it.
let queue: Promise<void> = Promise.resolve();

const reportFailure = (error: unknown): void =>
	console.error("senly-studio-demo:", error);

const attach = (client: Client): void => {
	clients.add(client);
	client.postMessage(bootState);
	client.onmessage = (event) => {
		if (event.data.type !== "request") return;
		const message = event.data;
		// Cancel only aborts the run's signal, so it must reach the worker while the run it targets holds the queue.
		const cancel =
			message.target === "studio" &&
			message.method === "POST" &&
			new URL(message.url, DEMO_API_ORIGIN).pathname === CANCEL_PATH;
		if (cancel) {
			serve(message).catch(reportFailure);
			return;
		}
		queue = queue.then(() => serve(message)).catch(reportFailure);
	};
};

type SharedScope = { onconnect: ((event: MessageEvent) => void) | null };

const scope = globalThis as unknown as Partial<SharedScope> & Client;

if ("onconnect" in scope) {
	scope.onconnect = (event) => {
		const [port] = event.ports;
		if (port === undefined) return;
		attach(port as unknown as Client);
		port.start();
	};
} else {
	attach(scope);
}
