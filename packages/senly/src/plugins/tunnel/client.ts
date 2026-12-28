import { Buffer } from "node:buffer";
import type { ClientRequest, IncomingMessage } from "node:http";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { setTimeout as wait } from "node:timers/promises";

import * as z from "zod";

import { realClock } from "@/core/context/clock";

import type {
	CallbackKind,
	HeaderPairs,
	NoticeEvent,
	RelayToApp,
	RelayToRelay,
} from "./worker/protocol";
import {
	CONNECT_HEADER,
	connectHeaderValue,
	fromBase64,
	openFrame,
	RELAY_PATH,
	toBase64,
} from "./worker/protocol";

const RESTART_BACKOFF_INITIAL_MS = 1_000;
const RESTART_BACKOFF_MAX_MS = 30_000;
const READY_TIMEOUT_MS = 30_000;
const PING_INTERVAL_MS = 25_000;
const PONG_TIMEOUT_MS = 10_000;
const LOCAL_RETRY_INITIAL_MS = 250;
const LOCAL_RETRY_MAX_MS = 2_000;
const LOCAL_RETRY_LIMIT_MS = 60_000;
const PROBE_TIMEOUT_MS = 5_000;
const SEEN_LIMIT = 1_000;

const HOP_BY_HOP = new Set([
	"connection",
	"keep-alive",
	"transfer-encoding",
	"upgrade",
	"proxy-connection",
]);

const SOCKET_HANDSHAKE_HEADERS = new Set([
	"connection",
	"upgrade",
	"sec-websocket-key",
	"sec-websocket-version",
	"sec-websocket-extensions",
	"sec-websocket-protocol",
]);

export type RelayLogger = {
	info(message: string): void;
	warn(message: string): void;
	error(message: string): void;
};

export type RelayNoticeEvent = NoticeEvent | "callback.replayed";

export type RelayNotice = {
	event: RelayNoticeEvent;
	arrivedAt: number;
	path: string;
	method?: string;
	ip?: string | null;
	kind?: CallbackKind;
};

export type RelayOutcome = "connected" | "stopped";

export type Relay = {
	ready: Promise<RelayOutcome>;
	stop: () => Promise<void>;
};

export type StartRelayOptions = {
	url: string;
	key: string;
	origin: string;
	logger?: RelayLogger;
	readyTimeoutMs?: number;
	onConnected?: () => void;
	onDisconnected?: (retryInMs: number) => void;
	onFailed?: (message: string) => void;
	onNotice?: (notice: RelayNotice) => void;
};

type LocalExchange = {
	request: ClientRequest;
	closed: boolean;
};

type NodeWebSocketInit = {
	protocols?: string[];
	headers?: Record<string, string>;
};

type NodeWebSocketConstructor = typeof WebSocket &
	(new (
		url: string | URL,
		init?: string | string[] | NodeWebSocketInit,
	) => WebSocket);

const openWebSocket = (url: URL, init: NodeWebSocketInit): WebSocket => {
	// SAFETY: Node and Bun accept a `{ protocols, headers }` options object in `WebSocket`; the DOM type only declares `string | string[]`.
	const SocketConstructor = WebSocket as NodeWebSocketConstructor;
	return new SocketConstructor(url, init);
};

const errnoSchema = z.object({
	code: z.string(),
});

const toPairs = (raw: string[]): HeaderPairs => {
	const pairs: HeaderPairs = [];
	for (let index = 0; index + 1 < raw.length; index += 2) {
		const name = raw[index];
		const value = raw[index + 1];
		if (name !== undefined && value !== undefined) {
			pairs.push([name, value]);
		}
	}
	return pairs;
};

const toLocalHeaders = (
	headers: HeaderPairs,
	ip: string | null,
	skip: ReadonlySet<string>,
): string[] => {
	const flat: string[] = [];
	for (const [name, value] of headers) {
		const lower = name.toLowerCase();
		if (skip.has(lower) || lower === "cf-connecting-ip") continue;
		flat.push(name, value);
	}
	if (ip) flat.push("cf-connecting-ip", ip);
	return flat;
};

const isRefused = (error: unknown): boolean => {
	const parsed = errnoSchema.safeParse(error);
	if (!parsed.success) return false;
	const { code } = parsed.data;
	return (
		code === "ECONNREFUSED" ||
		code === "ECONNRESET" ||
		code === "EPIPE" ||
		code === "ETIMEDOUT"
	);
};

const pathOf = (target: string): string => target.split("?")[0] ?? target;

const localSocketUrl = (origin: URL, target: string): URL | null => {
	if (!/^\/(?![/\\])/.test(target)) return null;
	const queryAt = target.indexOf("?");
	const url = new URL(origin.href);
	url.protocol = origin.protocol === "https:" ? "wss:" : "ws:";
	url.pathname = queryAt === -1 ? target : target.slice(0, queryAt);
	url.search = queryAt === -1 ? "" : target.slice(queryAt);
	return url.host === origin.host ? url : null;
};

const closeSocket = (socket: WebSocket, code: number, reason: string): void => {
	try {
		socket.close(
			code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000,
			reason,
		);
	} catch {}
};

export const startRelay = (options: StartRelayOptions): Relay => {
	const origin = new URL(options.origin);
	const send = origin.protocol === "https:" ? httpsRequest : httpRequest;
	const socketUrl = new URL(RELAY_PATH, options.url);
	socketUrl.protocol = socketUrl.protocol === "http:" ? "ws:" : "wss:";
	const readyTimeoutMs = options.readyTimeoutMs ?? READY_TIMEOUT_MS;

	let socket: WebSocket | null = null;
	let stopping = false;
	let attempt = 0;
	let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
	let pingTimer: ReturnType<typeof setInterval> | undefined;
	let pongTimer: ReturnType<typeof setTimeout> | undefined;
	let connectedOnce = false;
	let work: Promise<unknown> = Promise.resolve();

	const exchanges = new Map<string, LocalExchange>();
	const localSockets = new Map<string, WebSocket>();
	const seen = new Set<string>();

	const ready = Promise.withResolvers<RelayOutcome>();
	const readyTimer = setTimeout(() => {
		if (connectedOnce) return;
		const message = `The relay did not connect to ${options.url} within ${readyTimeoutMs}ms.`;
		options.onFailed?.(message);
		ready.reject(new Error(message));
	}, readyTimeoutMs);
	ready.promise.catch(() => {});

	const transmit = (frame: RelayToRelay) => {
		if (socket?.readyState === WebSocket.OPEN)
			socket.send(JSON.stringify(frame));
	};

	const remember = (id: string) => {
		seen.add(id);
		if (seen.size > SEEN_LIMIT) {
			const oldest = seen.values().next().value;
			if (oldest !== undefined) seen.delete(oldest);
		}
	};

	const requestLocal = (input: {
		method: string;
		target: string;
		headers: string[];
		body?: Uint8Array;
	}): Promise<IncomingMessage> => {
		const { promise, resolve, reject } =
			Promise.withResolvers<IncomingMessage>();
		const outgoing = send(
			{
				hostname: origin.hostname,
				port: origin.port || undefined,
				method: input.method,
				path: input.target,
				headers: input.headers,
			},
			resolve,
		);
		outgoing.on("error", reject);
		outgoing.end(input.body);
		return promise;
	};

	const forwardCallback = async (
		frame: Extract<RelayToApp, { t: "cb" }>,
	): Promise<number | null> => {
		const headers = toLocalHeaders(frame.h, frame.ip, HOP_BY_HOP);
		const started = realClock.now().getTime();
		let delay = LOCAL_RETRY_INITIAL_MS;
		while (!stopping && socket?.readyState === WebSocket.OPEN) {
			try {
				const response = await requestLocal({
					method: frame.m,
					target: frame.u,
					headers,
					body: fromBase64(frame.d),
				});
				response.resume();
				return response.statusCode ?? 0;
			} catch (error) {
				if (
					!isRefused(error) ||
					realClock.now().getTime() - started > LOCAL_RETRY_LIMIT_MS
				) {
					options.logger?.warn(
						`Callback ${pathOf(frame.u)} did not reach the app: ${error instanceof Error ? error.message : String(error)}`,
					);
					return null;
				}
				await wait(delay);
				delay = Math.min(delay * 2, LOCAL_RETRY_MAX_MS);
			}
		}
		return null;
	};

	const handleCallback = async (frame: Extract<RelayToApp, { t: "cb" }>) => {
		if (seen.has(frame.id)) {
			transmit({ t: "ack", id: frame.id });
			return;
		}
		const status = await forwardCallback(frame);
		if (status === null || status < 200 || status >= 300) return;
		remember(frame.id);
		if (frame.replay) {
			options.onNotice?.({
				event: "callback.replayed",
				arrivedAt: frame.at,
				path: pathOf(frame.u),
				method: frame.m,
				ip: frame.ip,
				kind: frame.kind,
			});
		}
		transmit({ t: "ack", id: frame.id });
	};

	const handleNotice = (frame: Extract<RelayToApp, { t: "nt" }>) => {
		options.onNotice?.({
			event: frame.event,
			arrivedAt: frame.at,
			path: frame.path,
			method: frame.method,
			ip: frame.ip,
			kind: frame.kind,
		});
		transmit({ t: "ack", id: frame.id });
	};

	const startExchange = (frame: Extract<RelayToApp, { t: "req" }>) => {
		const exchange: LocalExchange = {
			request: send({
				hostname: origin.hostname,
				port: origin.port || undefined,
				method: frame.m,
				path: frame.u,
				headers: toLocalHeaders(frame.h, frame.ip, HOP_BY_HOP),
			}),
			closed: false,
		};
		exchanges.set(frame.id, exchange);
		exchange.request.on("response", (response) => {
			const headers = toPairs(response.rawHeaders).filter(
				([name]) => !HOP_BY_HOP.has(name.toLowerCase()),
			);
			transmit({
				t: "res",
				id: frame.id,
				s: response.statusCode ?? 502,
				st: response.statusMessage ?? "",
				h: headers,
			});
			response.on("data", (chunk: Uint8Array) =>
				transmit({ t: "rsb", id: frame.id, d: toBase64(chunk) }),
			);
			response.on("end", () => {
				exchanges.delete(frame.id);
				transmit({ t: "rse", id: frame.id });
			});
			response.on("error", (error) => {
				exchanges.delete(frame.id);
				transmit({ t: "rerr", id: frame.id, message: error.message });
			});
		});
		exchange.request.on("error", (error) => {
			if (exchange.closed) return;
			exchanges.delete(frame.id);
			transmit({
				t: "rerr",
				id: frame.id,
				message: `The app did not answer ${frame.m} ${pathOf(frame.u)}: ${error.message}`,
			});
		});
		if (frame.end) exchange.request.end();
	};

	const openLocalSocket = (frame: Extract<RelayToApp, { t: "wso" }>) => {
		const target = localSocketUrl(origin, frame.u);
		if (!target) {
			transmit({
				t: "wso-err",
				id: frame.id,
				message: "The WebSocket path must start with one slash.",
			});
			return;
		}
		const headers = Object.fromEntries(
			toPairs(toLocalHeaders(frame.h, frame.ip, SOCKET_HANDSHAKE_HEADERS)),
		);
		let opened = false;
		let local: WebSocket;
		try {
			local = openWebSocket(target, {
				protocols: frame.protocols,
				headers,
			});
		} catch (error) {
			transmit({
				t: "wso-err",
				id: frame.id,
				message: error instanceof Error ? error.message : String(error),
			});
			return;
		}
		local.binaryType = "arraybuffer";
		localSockets.set(frame.id, local);
		local.addEventListener("open", () => {
			opened = true;
			transmit({ t: "wso-ok", id: frame.id, protocol: local.protocol });
		});
		local.addEventListener("message", (event) => {
			const { data } = event;
			if (data instanceof ArrayBuffer) {
				transmit({
					t: "wsm",
					id: frame.id,
					d: toBase64(new Uint8Array(data)),
					bin: true,
				});
				return;
			}
			const parsed = z.string().safeParse(data);
			if (!parsed.success) return;
			transmit({
				t: "wsm",
				id: frame.id,
				d: Buffer.from(parsed.data, "utf8").toString("base64"),
				bin: false,
			});
		});
		local.addEventListener("error", () => {
			if (!opened) {
				localSockets.delete(frame.id);
				transmit({
					t: "wso-err",
					id: frame.id,
					message: `The app did not accept the WebSocket at ${pathOf(frame.u)}.`,
				});
			}
		});
		local.addEventListener("close", (event) => {
			if (!localSockets.delete(frame.id)) return;
			if (opened) {
				transmit({
					t: "wsc",
					id: frame.id,
					code: event.code,
					reason: event.reason,
				});
			}
		});
	};

	const onFrame = (frame: RelayToApp) => {
		switch (frame.t) {
			case "req":
				startExchange(frame);
				return;
			case "rqb":
				exchanges.get(frame.id)?.request.write(fromBase64(frame.d));
				return;
			case "rqe":
				exchanges.get(frame.id)?.request.end();
				return;
			case "abort": {
				const exchange = exchanges.get(frame.id);
				if (exchange) {
					exchange.closed = true;
					exchange.request.destroy();
					exchanges.delete(frame.id);
				}
				return;
			}
			case "wso":
				openLocalSocket(frame);
				return;
			case "wsm": {
				const local = localSockets.get(frame.id);
				if (local?.readyState !== WebSocket.OPEN) return;
				local.send(
					frame.bin
						? fromBase64(frame.d)
						: Buffer.from(frame.d, "base64").toString("utf8"),
				);
				return;
			}
			case "wsc":
				{
					const local = localSockets.get(frame.id);
					if (local) closeSocket(local, frame.code, frame.reason);
				}
				localSockets.delete(frame.id);
				return;
			case "next": {
				const current = socket;
				work = work
					.then(() => {
						if (socket === current) transmit(frame);
					})
					.catch(() => {});
				return;
			}
			case "cb":
				work = work.then(() => handleCallback(frame)).catch(() => {});
				return;
			case "nt":
				work = work.then(() => handleNotice(frame)).catch(() => {});
				return;
		}
	};

	const closeLocal = () => {
		for (const exchange of exchanges.values()) {
			exchange.closed = true;
			exchange.request.destroy();
		}
		exchanges.clear();
		for (const local of localSockets.values())
			closeSocket(local, 1000, "relay closed");
		localSockets.clear();
	};

	const stopTimers = () => {
		clearInterval(pingTimer);
		clearTimeout(pongTimer);
	};

	const explainRefusal = async (authHeader: string) => {
		const probeUrl = new URL(socketUrl);
		probeUrl.protocol = probeUrl.protocol === "ws:" ? "http:" : "https:";
		try {
			const response = await fetch(probeUrl, {
				headers: { [CONNECT_HEADER]: authHeader },
				signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
			});
			const body = (await response.text()).slice(0, 300);
			if (response.status === 401) {
				options.logger?.warn(`The relay refused the connection. ${body}`);
			}
		} catch {}
	};

	const connect = () => {
		if (stopping) return;
		const issuedAt = realClock.now().getTime();
		const authHeader = connectHeaderValue(options.key, issuedAt);
		let opened = false;
		const current = openWebSocket(socketUrl, {
			headers: { [CONNECT_HEADER]: authHeader },
		});
		socket = current;

		current.addEventListener("open", () => {
			opened = true;
			attempt = 0;
			connectedOnce = true;
			clearTimeout(readyTimer);
			transmit({ t: "ready" });
			options.onConnected?.();
			ready.resolve("connected");
			pingTimer = setInterval(() => {
				current.send("ping");
				pongTimer = setTimeout(
					() => current.close(4000, "no pong"),
					PONG_TIMEOUT_MS,
				);
			}, PING_INTERVAL_MS);
		});

		current.addEventListener("message", (event) => {
			const parsed = z.string().safeParse(event.data);
			if (!parsed.success) return;
			if (parsed.data === "pong") {
				clearTimeout(pongTimer);
				return;
			}
			const frame = openFrame(options.key, parsed.data);
			if (!frame) {
				options.logger?.warn(
					"Dropped a relay message that had no valid signature.",
				);
				return;
			}
			onFrame(frame);
		});

		current.addEventListener("close", () => {
			stopTimers();
			closeLocal();
			if (socket === current) socket = null;
			if (stopping) return;
			if (!opened) void explainRefusal(authHeader);
			attempt += 1;
			const delay = Math.min(
				RESTART_BACKOFF_INITIAL_MS * 2 ** (attempt - 1),
				RESTART_BACKOFF_MAX_MS,
			);
			options.logger?.warn(
				`Relay connection closed; reconnecting in ${delay}ms`,
			);
			options.onDisconnected?.(delay);
			reconnectTimer = setTimeout(connect, delay);
		});
		current.addEventListener("error", () => {});
	};

	connect();

	return {
		ready: ready.promise,
		stop: async () => {
			stopping = true;
			clearTimeout(readyTimer);
			clearTimeout(reconnectTimer);
			stopTimers();
			closeLocal();
			ready.resolve("stopped");
			socket?.close(1000, "stopped");
			socket = null;
		},
	};
};
