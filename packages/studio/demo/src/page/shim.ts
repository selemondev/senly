import {
	DEMO_API_ORIGIN,
	DEMO_PORT,
	DEMO_TOKEN,
	PARENT_MESSAGE_SOURCE,
} from "../protocol";
import type {
	AbortMessage,
	BootMessage,
	ParentMessage,
	RequestMessage,
	ResponseMessage,
} from "../protocol";

// Runs before the UI or the reference module evaluates: it pairs the page, defaults the theme, and routes
// every connector request to the in-browser worker.

const PAIRING_KEY = "senly-studio.pairing";
const THEME_KEY = "senly-studio.theme";

sessionStorage.setItem(
	PAIRING_KEY,
	JSON.stringify({ token: DEMO_TOKEN, port: DEMO_PORT }),
);
if (localStorage.getItem(THEME_KEY) === null) {
	localStorage.setItem(THEME_KEY, "light");
}

const embedded = window.parent !== window;

const tellParent = (message: ParentMessage): void => {
	if (embedded) window.parent.postMessage(message, window.location.origin);
};

type Control = {
	postMessage(message: RequestMessage, transfer: Transferable[]): void;
};

const failBoot = (message: string): void => {
	bootState = { type: "boot", state: "error", message };
	tellParent({ source: PARENT_MESSAGE_SOURCE, state: "error", message });
};

const onBootMessage = (event: MessageEvent<BootMessage>): void => {
	const message = event.data;
	if (message.type !== "boot" || bootState.state === "error") return;
	bootState = message;
	if (message.state === "loading") {
		tellParent({
			source: PARENT_MESSAGE_SOURCE,
			state: "loading",
			progress: message.progress,
		});
	} else if (message.state === "ready") {
		console.info("senly-studio-demo: worker ready", message.timings);
		scheduleReady();
	} else {
		failBoot(message.message);
	}
};

const WORKER_NAME = "senly-studio-demo";

// The UI and the reference share one worker, and so one database, when the browser has SharedWorker.
const connectWorker = (): Control => {
	if (typeof SharedWorker === "function") {
		try {
			const shared = new SharedWorker(__DEMO_WORKER_URL__, {
				type: "module",
				name: WORKER_NAME,
			});
			shared.addEventListener("error", () =>
				failBoot("The Studio demo worker failed to start."),
			);
			shared.port.addEventListener("message", onBootMessage);
			shared.port.start();
			return shared.port;
		} catch {
			// Some embedding contexts refuse SharedWorker; a dedicated worker does the same job for one page.
		}
	}
	const worker = new Worker(__DEMO_WORKER_URL__, {
		type: "module",
		name: WORKER_NAME,
	});
	worker.addEventListener("error", () =>
		failBoot("The Studio demo worker failed to start."),
	);
	worker.addEventListener("message", onBootMessage);
	return worker;
};

let bootState: BootMessage = { type: "boot", state: "loading", progress: 0 };
tellParent({ source: PARENT_MESSAGE_SOURCE, state: "loading", progress: 0 });
const control = connectWorker();

// Ready for the parent means the worker has booted and the first route has rendered with its data, which
// the page shows by going quiet: no request in flight for a short while, then a painted frame.
let inFlight = 0;
let answered = 0;
let readySent = false;
let quietTimer: number | undefined;

const QUIET_MS = 150;
const READY_FALLBACK_MS = 10_000;

const sendReady = (): void => {
	if (readySent || bootState.state !== "ready") return;
	readySent = true;
	tellParent({ source: PARENT_MESSAGE_SOURCE, state: "ready" });
};

const afterPaint = (): Promise<void> => {
	const { promise, resolve } = Promise.withResolvers<void>();
	// A hidden iframe gets no animation frames, so a timer stands in.
	const fallback = window.setTimeout(resolve, 500);
	requestAnimationFrame(() =>
		requestAnimationFrame(() => {
			window.clearTimeout(fallback);
			resolve();
		}),
	);
	return promise;
};

const checkQuiet = (): void => {
	if (readySent || bootState.state !== "ready") return;
	window.clearTimeout(quietTimer);
	if (inFlight > 0 || answered === 0) return;
	quietTimer = window.setTimeout(() => {
		if (inFlight > 0) return;
		void afterPaint().then(sendReady);
	}, QUIET_MS);
};

function scheduleReady(): void {
	checkQuiet();
	window.setTimeout(sendReady, READY_FALLBACK_MS);
}

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

const abortReason = (signal: AbortSignal): unknown =>
	signal.reason ?? new DOMException("The operation was aborted.", "AbortError");

const demoFetch = async (
	request: Request,
	lane: RequestMessage["target"],
): Promise<Response> => {
	const { signal } = request;
	if (signal.aborted) throw abortReason(signal);
	const body =
		request.method === "GET" || request.method === "HEAD"
			? null
			: new Uint8Array(await request.arrayBuffer());
	const target = new URL(request.url);
	const channel = new MessageChannel();
	const port = channel.port1;

	const { promise, resolve, reject } = Promise.withResolvers<Response>();
	let stream: ReadableStreamDefaultController<Uint8Array> | null = null;
	let responded = false;
	let counted = true;
	let done = false;
	inFlight += 1;

	const uncount = (): void => {
		if (!counted) return;
		counted = false;
		inFlight -= 1;
		answered += 1;
		checkQuiet();
	};
	const finish = (): void => {
		if (done) return;
		done = true;
		signal.removeEventListener("abort", onAbort);
		port.close();
		uncount();
	};
	const drop = (): void => {
		const message: AbortMessage = { type: "abort" };
		port.postMessage(message);
		finish();
	};
	function onAbort(): void {
		const reason = abortReason(signal);
		if (responded) stream?.error(reason);
		else reject(reason);
		drop();
	}
	signal.addEventListener("abort", onAbort, { once: true });

	port.onmessage = (event: MessageEvent<ResponseMessage>) => {
		const message = event.data;
		if (message.type === "head") {
			responded = true;
			const headers = new Headers(message.headers);
			const responseBody = NULL_BODY_STATUSES.has(message.status)
				? null
				: new ReadableStream<Uint8Array>({
						start: (controller) => {
							stream = controller;
						},
						cancel: drop,
					});
			const response = new Response(responseBody, {
				status: message.status,
				headers,
			});
			// A constructed Response has an empty url, and the Reference prints the url under each result.
			Object.defineProperty(response, "url", { value: request.url });
			resolve(response);
			// An open event stream is the page idling, not loading.
			if (headers.get("content-type")?.startsWith("text/event-stream"))
				uncount();
			return;
		}
		if (message.type === "chunk") {
			stream?.enqueue(message.data);
			return;
		}
		if (message.type === "end") {
			stream?.close();
			finish();
			return;
		}
		// fetch reports a dead connection as a TypeError, which the apps already map to "unreachable".
		const failure = new TypeError(message.message);
		if (responded) stream?.error(failure);
		else reject(failure);
		finish();
	};

	const transfer: Transferable[] = [channel.port2];
	if (body !== null) transfer.push(body.buffer);
	control.postMessage(
		{
			type: "request",
			target: lane,
			method: request.method,
			url: `${target.pathname}${target.search}`,
			headers: Object.fromEntries(request.headers),
			body,
			port: channel.port2,
		},
		transfer,
	);
	return promise;
};

// Both apps call the connector at its loopback address in production builds; the range matches the pairing check.
const CONNECTOR_URL = /^http:\/\/127\.0\.0\.1:(498[3-9]|499[0-3])\//;

const realFetch = window.fetch.bind(window);

const shimmedFetch = (
	input: RequestInfo | URL,
	init?: RequestInit,
): Promise<Response> => {
	const url =
		typeof input === "string"
			? input
			: input instanceof URL
				? input.href
				: input.url;
	if (CONNECTOR_URL.test(url))
		return demoFetch(new Request(input, init), "studio");
	if (url.startsWith(`${DEMO_API_ORIGIN}/`))
		return demoFetch(new Request(input, init), "api");
	return realFetch(input, init);
};

window.fetch = Object.assign(shimmedFetch, {
	preconnect: realFetch.preconnect,
});
