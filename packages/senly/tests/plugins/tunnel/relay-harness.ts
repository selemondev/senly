import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import type { WebSocket as WsSocket } from "ws";
import { WebSocketServer } from "ws";

import { realClock } from "@/core/context/clock";
import type { Relay, RelayNotice } from "@/core/plugins/tunnel/client";
import { startRelay } from "@/core/plugins/tunnel/client";
import { RELAY_COMPATIBILITY } from "@/core/plugins/tunnel/cloudflare";
import { deriveRelayKey } from "@/core/plugins/tunnel/reconcile";
import { RELAY_WORKER_SOURCE } from "@/core/plugins/tunnel/relay-worker.generated";
import {
	CONNECT_HEADER,
	connectHeaderValue,
	signFrame,
} from "@/core/plugins/tunnel/worker/protocol";
import type {
	RelayToApp,
	RelayCallback,
} from "@/core/plugins/tunnel/worker/protocol";

export const KEY = deriveRelayKey("test-token");
export const SAFARICOM_IP = "196.201.214.200";
export const STK_PATH = "/api/senly/payment_intents/callback";
export const CONFIRMATION_PATH = "/api/senly/providers/daraja/c2b/confirmation";
export const VALIDATION_PATH = "/api/senly/providers/daraja/c2b/validation";
export const callbackPolicy = (
	path: string,
	label = "plugin",
): RelayCallback => ({
	path,
	kind: "event",
	relay: {
		delivery: "queue",
		label,
		allowedIps: [SAFARICOM_IP],
		responseBody: JSON.stringify({ ResultCode: 0, ResultDesc: "Accepted" }),
	},
});

export const validationPolicy = (path: string): RelayCallback => ({
	path,
	kind: "validation",
	relay: {
		delivery: "validation",
		allowedIps: [SAFARICOM_IP],
		rejectionBody: JSON.stringify({
			ResultCode: "C2B00011",
			ResultDesc: "Rejected",
		}),
	},
});

const callbacks = [
	callbackPolicy(STK_PATH, "stk"),
	callbackPolicy(CONFIRMATION_PATH, "c2b_confirmation"),
	validationPolicy(VALIDATION_PATH),
];

export type RelayWorker = {
	url: URL;
	request(
		path: string,
		init?: RequestInit & { ip?: string },
	): Promise<Response>;
	requestAs(
		hostname: string,
		path: string,
		init?: { ip?: string },
	): Promise<{ status: number; text: string }>;
	dispose(): Promise<void>;
};

export const connectHeaders = (
	key = KEY,
	issuedAt = realClock.now().getTime(),
) => ({
	[CONNECT_HEADER]: connectHeaderValue(key, issuedAt),
});

type WorkerBindings = {
	CALLBACKS: string;
	EXPOSE?: "app" | "callbacks" | "studio";
	RELAY_KEY: string;
	RETENTION_MS?: string;
	MAX_QUEUED?: string;
};

export const startWorker = async (
	options: {
		retentionMs?: number;
		maxQueued?: number;
		expose?: "app" | "callbacks" | "studio";
		callbacks?: readonly RelayCallback[];
	} = {},
): Promise<RelayWorker> => {
	const bindings: WorkerBindings = {
		CALLBACKS: JSON.stringify(options.callbacks ?? callbacks),
		RELAY_KEY: KEY,
		...(options.expose && { EXPOSE: options.expose }),
	};
	if (options.retentionMs !== undefined) {
		bindings.RETENTION_MS = String(options.retentionMs);
	}
	if (options.maxQueued !== undefined) {
		bindings.MAX_QUEUED = String(options.maxQueued);
	}
	const worker = convertV4MiniflareOptions({
		modules: [
			{ type: "ESModule", path: "worker.js", contents: RELAY_WORKER_SOURCE },
		],
		compatibilityDate: RELAY_COMPATIBILITY.date,
		compatibilityFlags: [...RELAY_COMPATIBILITY.flags],
		durableObjects: { RELAY: { className: "SenlyRelay", useSQLite: true } },
		bindings,
	});
	const mf = new Miniflare(worker);
	const url = await mf.ready;
	return {
		url,
		request: (path, { ip = "203.0.113.9", ...init } = {}) => {
			const headers = new Headers(init.headers);
			headers.set("cf-connecting-ip", ip);
			return fetch(new URL(path, url), { ...init, headers });
		},
		requestAs: async (hostname, path, { ip = "203.0.113.9" } = {}) => {
			const response = await fetch(new URL(path, url), {
				headers: { host: hostname, "cf-connecting-ip": ip },
			});
			return { status: response.status, text: await response.text() };
		},
		dispose: () => mf.dispose(),
	};
};

export type SeenRequest = {
	method: string;
	url: string;
	headers: IncomingMessage["headers"];
	body: Buffer;
};

export type Origin = {
	url: string;
	port: number;
	requests: SeenRequest[];
	sockets: {
		protocol: string;
		url: string;
		headers: IncomingMessage["headers"];
	}[];
	close(): Promise<void>;
};

export type OriginHandler = (
	request: SeenRequest,
	response: ServerResponse,
) => void | Promise<void>;

export const startOrigin = async (
	handler: OriginHandler,
	port = 0,
): Promise<Origin> => {
	const requests: SeenRequest[] = [];
	const sockets: Origin["sockets"] = [];
	const server = createServer(async (request, response) => {
		const chunks: Buffer[] = [];
		for await (const chunk of request) {
			chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
		}
		const seen = {
			method: request.method ?? "GET",
			url: request.url ?? "/",
			headers: request.headers,
			body: Buffer.concat(chunks),
		};
		requests.push(seen);
		await handler(seen, response);
	});
	const sockets$ = new WebSocketServer({
		server,
		handleProtocols: (protocols) => [...protocols][0] ?? false,
	});
	sockets$.on("connection", (socket, request) => {
		sockets.push({
			protocol: socket.protocol,
			url: request.url ?? "/",
			headers: request.headers,
		});
		socket.on("message", (data, isBinary) =>
			socket.send(data, { binary: isBinary }),
		);
	});
	await new Promise<void>((done) => server.listen(port, "127.0.0.1", done));
	// SAFETY: server.listen bound an IPv4 TCP socket on 127.0.0.1, so server.address() returns AddressInfo.
	const bound = (server.address() as AddressInfo).port;
	return {
		url: `http://127.0.0.1:${bound}`,
		port: bound,
		requests,
		sockets,
		close: () =>
			new Promise<void>((done) => {
				sockets$.close();
				for (const client of sockets$.clients) client.terminate();
				server.closeAllConnections();
				server.close(() => done());
			}),
	};
};

export const respond =
	(
		status: number,
		body = "",
		headers: Record<string, string> = {},
	): OriginHandler =>
	(_request, response) => {
		response.writeHead(status, headers);
		response.end(body);
	};

export type ConnectedRelay = {
	relay: Relay;
	notices: RelayNotice[];
	warnings: string[];
};

export const connectRelay = async (
	worker: RelayWorker,
	origin: string,
	options: { key?: string } = {},
): Promise<ConnectedRelay> => {
	const notices: RelayNotice[] = [];
	const warnings: string[] = [];
	const relay = startRelay({
		url: worker.url.href,
		key: options.key ?? KEY,
		origin,
		logger: { info: () => {}, warn: (m) => warnings.push(m), error: () => {} },
		onNotice: (notice) => notices.push(notice),
	});
	await relay.ready;
	return { relay, notices, warnings };
};

export type FakeRelay = {
	url: string;
	send(frame: RelayToApp, key?: string): void;
	sendRaw(text: string): void;
	received: unknown[];
	connected: Promise<void>;
	close(): Promise<void>;
};

export const startFakeRelay = async (): Promise<FakeRelay> => {
	const server = createServer();
	const sockets = new WebSocketServer({ server });
	const received: unknown[] = [];
	const { promise: connected, resolve } = Promise.withResolvers<void>();
	let live: WsSocket | undefined;
	sockets.on("connection", (socket) => {
		live = socket;
		socket.on("message", (data) => {
			const text = String(data);
			if (text !== "ping") received.push(JSON.parse(text));
		});
		resolve();
	});
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	// SAFETY: server.listen bound an IPv4 TCP socket on 127.0.0.1, so server.address() returns AddressInfo.
	const { port } = server.address() as AddressInfo;
	return {
		url: `http://127.0.0.1:${port}`,
		send: (frame, key = KEY) => live?.send(signFrame(key, frame)),
		sendRaw: (text) => live?.send(text),
		received,
		connected,
		close: () =>
			new Promise<void>((done) => {
				for (const client of sockets.clients) client.terminate();
				sockets.close();
				server.close(() => done());
			}),
	};
};

export const until = async (
	check: () => boolean,
	timeoutMs = 10_000,
): Promise<void> => {
	const started = Date.now();
	while (!check()) {
		if (Date.now() - started > timeoutMs) throw new Error("until: timed out");
		await new Promise((done) => setTimeout(done, 25));
	}
};

export const readUntil = async (
	reader: ReadableStreamDefaultReader<Uint8Array>,
	marker: string,
): Promise<string> => {
	const decoder = new TextDecoder();
	let text = "";
	while (!text.includes(marker)) {
		const { done, value } = await reader.read();
		if (done) break;
		text += decoder.decode(value, { stream: true });
	}
	return text;
};

// STRUCTURAL: test helper accepts any JSON-serializable callback payload to POST to the relay.
export const callback = (
	relayWorker: RelayWorker,
	path: string,
	body: unknown,
	ip = SAFARICOM_IP,
) =>
	relayWorker.request(path, {
		method: "POST",
		ip,
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});

export const bodies = (app: Origin) =>
	app.requests.map((request) => JSON.parse(request.body.toString()));
