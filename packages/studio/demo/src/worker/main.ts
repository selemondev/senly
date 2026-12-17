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
	setOnMessage(handler: (event: MessageEvent<RequestMessage>) => void): void;
};

const clients = new Set<Client>();
let bootState: BootMessage = { type: "boot", state: "loading", progress: 0 };

const publish = (message: BootMessage): void => {
	bootState = message;
	for (const client of clients) client.postMessage(message);
};

let lastProgress = -1;
const booted: Promise<DemoServices> = bootDemo((progress) => {
	const rounded = Math.floor(progress * 100) / 100;
	if (rounded === lastProgress || bootState.state !== "loading") return;
	lastProgress = rounded;
	publish({ type: "boot", state: "loading", progress: rounded });
}).then(
	({ services, timings }) => {
		publish({ type: "boot", state: "ready", timings });
		return services;
	},
	// STRUCTURAL: Promise rejection handler receives arbitrary thrown boot errors.
	(error: unknown) => {
		const message = error instanceof Error ? error.message : String(error);
		publish({ type: "boot", state: "error", message });
		throw error;
	},
);
booted.catch(() => {});

const post = (port: MessagePort, message: ResponseMessage): void => {
	if (message.type === "chunk") {
		port.postMessage(message, [message.data.buffer]);
		return;
	}
	port.postMessage(message);
};

// STRUCTURAL: Formats arbitrary thrown catch/rejection values into an error message string.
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

let queue: Promise<void> = Promise.resolve();

// STRUCTURAL: Logs arbitrary rejected promise reasons from background request handling.
const reportFailure = (error: unknown): void =>
	console.error("senly-studio-demo:", error);

const attach = (client: Client): void => {
	clients.add(client);
	client.postMessage(bootState);
	client.setOnMessage((event) => {
		if (event.data.type !== "request") return;
		const message = event.data;
		const cancel =
			message.target === "studio" &&
			message.method === "POST" &&
			new URL(message.url, DEMO_API_ORIGIN).pathname === CANCEL_PATH;
		if (cancel) {
			serve(message).catch(reportFailure);
			return;
		}
		queue = queue.then(() => serve(message)).catch(reportFailure);
	});
};

if ("onconnect" in globalThis) {
	Reflect.set(globalThis, "onconnect", (event: MessageEvent) => {
		const [port] = event.ports;
		if (port === undefined) return;
		attach({
			postMessage: (message) => port.postMessage(message),
			setOnMessage: (handler) => {
				port.onmessage = handler;
			},
		});
		port.start();
	});
} else {
	attach({
		postMessage: (message) => globalThis.postMessage(message),
		setOnMessage: (handler) => {
			globalThis.onmessage = handler;
		},
	});
}
