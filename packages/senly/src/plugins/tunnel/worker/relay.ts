import { Buffer } from "node:buffer";

import { readCallbackBody } from "../../../payments/inbound/body-limit";
import { isAllowedIp } from "../../../payments/inbound/callback-ip";
import type {
	CallbackKind,
	RelayCallback,
	HeaderPairs,
	NoticeDetails,
	NoticeEvent,
	RelayToApp,
	RelayToRelay,
} from "./protocol";
import {
	ALARM_FLOOR_MS,
	BODY_CHUNK_BYTES,
	CONNECT_HEADER,
	callbackKey,
	fromBase64,
	isStudioRequest,
	MAX_QUEUED_CALLBACKS,
	NOTICE_BATCH,
	NOTICE_LIMIT,
	nowMs,
	RELAY_PATH,
	RETENTION_MS,
	readConnect,
	signFrame,
	studioRequestHeaders,
	toBase64,
	VALIDATION_TIMEOUT_MS,
	WEBSOCKET_OPEN_TIMEOUT_MS,
} from "./protocol";

type RelaySqlRow = {
	value?: unknown;
	n?: unknown;
	seq?: unknown;
	at?: unknown;
	payload?: unknown;
	oldest?: unknown;
	id?: unknown;
	kind?: unknown;
};

type SqlCursor = { toArray(): RelaySqlRow[] };

export type WebSocketAutoResponsePair = {
	readonly request: string;
	readonly response: string;
};

type DurableObjectId = { readonly __brand?: "DurableObjectId" };

export type RelayState = {
	storage: {
		sql: { exec(query: string, ...bindings: unknown[]): SqlCursor };
		getAlarm(): Promise<number | null>;
		setAlarm(time: number): Promise<void>;
	};
	blockConcurrencyWhile(callback: () => Promise<void>): void;
	acceptWebSocket(socket: WebSocket, tags: string[]): void;
	getWebSockets(tag?: string): WebSocket[];
	getTags(socket: WebSocket): string[];
	setWebSocketAutoResponse(pair: WebSocketAutoResponsePair): void;
};

type RelayNamespace = {
	idFromName(name: string): DurableObjectId;
	get(id: DurableObjectId): { fetch(request: Request): Promise<Response> };
};

export type RelayEnv = {
	RELAY: RelayNamespace;
	CALLBACKS: string;
	EXPOSE?: "callbacks" | "app" | "studio";
	SENLY_RELAY_HOSTNAME?: string;
	RELAY_KEY: string;
	RETENTION_MS?: string;
	MAX_QUEUED?: string;
};

declare const WebSocketPair: new () => { 0: WebSocket; 1: WebSocket };
declare const WebSocketRequestResponsePair: new (
	request: string,
	response: string,
) => WebSocketAutoResponsePair;
declare const FixedLengthStream: new (length: number) => TransformStream;

const isTestClockPath = (pathname: string): boolean =>
	pathname.split("/").some((segment) => {
		let decoded = segment;
		try {
			decoded = decodeURIComponent(segment);
		} catch {
			return false;
		}
		return decoded.toLowerCase() === "test_clocks";
	});

class CallbackTooLarge extends Error {}

const unavailable = () =>
	new Response(null, {
		status: 503,
		headers: { "retry-after": "30", "cache-control": "no-store" },
	});

const NO_BODY_STATUS = new Set([101, 204, 205, 304]);

const closeQuietly = (
	socket: WebSocket,
	code: number,
	reason: string,
): void => {
	try {
		socket.close(
			code === 1005 || code === 1006 || code === 1015 ? 1000 : code,
			reason,
		);
	} catch {}
};

const page = (status: number, title: string, text: string): Response =>
	new Response(
		`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1>${title}</h1><p>${text}</p></body></html>`,
		{
			status,
			headers: {
				"content-type": "text/html; charset=utf-8",
				"cache-control": "no-store",
			},
		},
	);

const appDown = () =>
	page(
		503,
		"The app is not running",
		"Start the app with the dev server, then reload this page.",
	);

const appFailed = (message: string) =>
	page(502, "The app did not answer", message);

const pairs = (headers: Headers): HeaderPairs => [...headers.entries()];

const REPLAY_BATCH = 32;
const GENERATION_TAG = "g:";

type PendingRequest = {
	method: string;
	generation: number;
	resolve(response: Response): void;
	writer?: WritableStreamDefaultWriter<Uint8Array>;
	queue: Promise<unknown>;
};

type PendingSocket = {
	generation: number;
	resolve(outcome: { protocol: string } | { error: string }): void;
};

type NoticeInput = {
	event: NoticeEvent;
	details: NoticeDetails;
	at: number;
};

export class SenlyRelay {
	private readonly callbacks: ReadonlyMap<string, RelayCallback>;
	private readonly requests = new Map<string, PendingRequest>();
	private readonly sockets = new Map<string, PendingSocket>();

	constructor(
		private readonly state: RelayState,
		private readonly env: RelayEnv,
	) {
		// SAFETY: provisionRelay validates the policies before serializing the Worker binding.
		const callbacks =
			env.EXPOSE === "studio"
				? []
				: (JSON.parse(env.CALLBACKS) as RelayCallback[]);
		this.callbacks = new Map(
			callbacks.map((callback) => [callbackKey(callback), callback]),
		);
		state.blockConcurrencyWhile(async () => {
			const { sql } = state.storage;
			sql.exec(
				"CREATE TABLE IF NOT EXISTS outbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL, at INTEGER NOT NULL, stored INTEGER NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL)",
			);
			sql.exec("CREATE INDEX IF NOT EXISTS outbox_id ON outbox(id)");
			sql.exec("CREATE INDEX IF NOT EXISTS outbox_stored ON outbox(stored)");
			sql.exec("CREATE INDEX IF NOT EXISTS outbox_kind ON outbox(kind)");
			sql.exec(
				"CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL)",
			);
		});
		state.setWebSocketAutoResponse(
			new WebSocketRequestResponsePair("ping", "pong"),
		);
	}

	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname === RELAY_PATH) return this.accept(request);
		if (this.env.EXPOSE === "studio") {
			const target = url.pathname + url.search;
			if (
				request.headers.has("upgrade") ||
				!isStudioRequest(request.method, target)
			)
				return new Response("Not found.", { status: 404 });
			return (
				(await this.forward({
					method: request.method,
					target,
					headers: studioRequestHeaders(target, pairs(request.headers)),
					ip: null,
					body: request.body,
					signal: request.signal,
				})) ?? unavailable()
			);
		}
		if (isTestClockPath(url.pathname)) {
			return new Response("Not found.", { status: 404 });
		}

		const ip = request.headers.get("cf-connecting-ip");
		const callback = this.callbacks.get(request.method + " " + url.pathname);
		if (callback && !request.headers.has("upgrade"))
			return this.callback(request, url, callback, ip);
		if (
			this.env.EXPOSE !== "app" ||
			this.callbacks.has("GET " + url.pathname) ||
			this.callbacks.has("POST " + url.pathname)
		)
			return new Response("Not found.", { status: 404 });
		return this.proxy(request, url, ip);
	}

	async alarm(): Promise<void> {
		this.expire();
		await this.scheduleExpiry();
	}

	private readMeta(key: string): number {
		const [row] = this.state.storage.sql
			.exec("SELECT value FROM meta WHERE key = ?", key)
			.toArray();
		return Number(row?.value ?? 0);
	}

	private writeMeta(key: string, value: number): void {
		this.state.storage.sql.exec(
			"INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
			key,
			value,
		);
	}

	private generation(socket: WebSocket): number {
		const tag = this.state
			.getTags(socket)
			.find((value) => value.startsWith(GENERATION_TAG));
		return Number(tag?.slice(GENERATION_TAG.length) ?? 0);
	}

	private app(): WebSocket | undefined {
		let newest: WebSocket | undefined;
		for (const socket of this.state.getWebSockets("app")) {
			if (!newest || this.generation(socket) > this.generation(newest)) {
				newest = socket;
			}
		}
		return newest;
	}

	private send(socket: WebSocket, frame: RelayToApp): void {
		socket.send(signFrame(this.env.RELAY_KEY, frame));
	}

	private caughtUp(app: WebSocket): boolean {
		return this.readMeta("caught_up") === this.generation(app);
	}

	private accept(request: Request): Response {
		const issuedAt = readConnect(
			this.env.RELAY_KEY,
			request.headers.get(CONNECT_HEADER),
			nowMs(),
		);
		if (issuedAt === null) {
			return new Response(
				"Unauthorized: the signature is wrong, or the clock of the app differs from the relay clock by more than 30 seconds.",
				{ status: 401 },
			);
		}
		if (issuedAt <= this.readMeta("connect")) {
			return new Response(
				"Unauthorized: the connection time is not newer than the last accepted connection. Another copy of the app connected after this one, or the clock moved back.",
				{ status: 401 },
			);
		}
		if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
			return new Response("Expected a WebSocket upgrade.", { status: 426 });
		}
		this.writeMeta("connect", issuedAt);

		const generation = this.readMeta("generation") + 1;
		this.writeMeta("generation", generation);
		for (const old of this.state.getWebSockets("app")) {
			closeQuietly(old, 1012, "replaced");
		}
		const pair = new WebSocketPair();
		this.state.acceptWebSocket(pair[1], [
			"app",
			`${GENERATION_TAG}${generation}`,
		]);
		// SAFETY: Cloudflare Workers extends `ResponseInit` with `webSocket` for 101 upgrades.
		const upgradeInit = {
			status: 101,
			webSocket: pair[0],
		} as ResponseInit;
		return new Response(null, upgradeInit);
	}

	private async callback(
		request: Request,
		url: URL,
		policy: RelayCallback,
		ip: string | null,
	): Promise<Response> {
		const { relay } = policy;
		const kind = relay.label ?? policy.kind;
		const path = url.pathname;
		if (
			relay.delivery !== "return" &&
			relay.allowedIps &&
			!isAllowedIp(relay.allowedIps, ip)
		) {
			this.addNotices(
				[
					{
						event: "callback.refused",
						details: { path, method: request.method, ip },
						at: nowMs(),
					},
				],
				true,
			);
			await this.scheduleExpiry();
			return new Response("Forbidden callback source IP.", { status: 403 });
		}

		let body: Uint8Array;
		try {
			body = await readCallbackBody(request, () => new CallbackTooLarge());
		} catch (error) {
			if (!(error instanceof CallbackTooLarge)) throw error;
			return new Response("Callback body is too large.", { status: 413 });
		}
		const headers = pairs(request.headers);
		const target = `${url.pathname}${url.search}`;

		if (relay.delivery !== "queue") {
			const answer = await this.forward({
				method: request.method,
				target,
				headers,
				ip,
				body,
				signal: request.signal,
				timeoutMs:
					relay.delivery === "validation" ? VALIDATION_TIMEOUT_MS : undefined,
			});
			if (relay.delivery !== "validation") return answer ?? unavailable();
			if (answer && answer.status < 500) return answer;
			await answer?.body?.cancel().catch(() => {});
			return relay.rejectionBody
				? new Response(relay.rejectionBody, {
						headers: {
							"content-type": relay.contentType ?? "application/json",
						},
					})
				: unavailable();
		}

		const id = crypto.randomUUID();
		const at = nowMs();
		const payload = {
			kind,
			m: request.method,
			u: target,
			h: headers,
			d: toBase64(body),
			ip,
		};
		const app = this.app();
		if (this.queueFull()) {
			this.addNotices(
				[
					{
						event: "callback.dropped",
						details: { path, method: request.method, ip, kind },
						at,
					},
				],
				true,
			);
			await this.scheduleExpiry();
			return unavailable();
		}
		if (!app) {
			this.addNotices(
				[
					{
						event: "callback.queued",
						details: { path, method: request.method, ip, kind },
						at,
					},
				],
				false,
			);
		}
		this.state.storage.sql.exec(
			"INSERT INTO outbox (id, at, stored, kind, payload) VALUES (?, ?, ?, 'cb', ?)",
			id,
			at,
			at,
			JSON.stringify(payload),
		);
		if (app && this.caughtUp(app))
			this.send(app, { t: "cb", id, at, replay: false, ...payload });
		await this.scheduleExpiry();
		return new Response(relay.responseBody, {
			headers: { "content-type": relay.contentType ?? "application/json" },
		});
	}

	private queueFull(): boolean {
		const { sql } = this.state.storage;
		const [row] = sql
			.exec("SELECT COUNT(*) AS n FROM outbox WHERE kind = 'cb'")
			.toArray();
		const limit = Number(this.env.MAX_QUEUED ?? MAX_QUEUED_CALLBACKS);
		return Number(row?.n ?? 0) >= limit;
	}

	private noticesFor(event: NoticeEvent, rows: RelaySqlRow[]): NoticeInput[] {
		return rows.slice(0, NOTICE_LIMIT).map((row) => {
			// SAFETY: `cb` outbox rows are serialized from `{ kind, m, u, h, d, ip }` in `callback()`.
			const payload = JSON.parse(String(row.payload)) as {
				u: string;
				m: string;
				kind: CallbackKind;
			};
			return {
				event,
				details: {
					path: payload.u.split("?")[0] ?? payload.u,
					method: payload.m,
					kind: payload.kind,
				},
				at: Number(row.at),
			};
		});
	}

	private addNotices(notices: NoticeInput[], live: boolean): void {
		if (notices.length === 0) return;
		const { sql } = this.state.storage;
		const stored = nowMs();
		const app = live ? this.app() : undefined;
		const ids = notices.map(() => crypto.randomUUID());

		for (let from = 0; from < notices.length; from += NOTICE_BATCH) {
			const chunk = notices.slice(from, from + NOTICE_BATCH);
			sql.exec(
				`INSERT INTO outbox (id, at, stored, kind, payload) VALUES ${chunk
					.map(() => "(?, ?, ?, 'nt', ?)")
					.join(", ")}`,
				...chunk.flatMap((notice, index) => [
					ids[from + index],
					notice.at,
					stored,
					JSON.stringify({ event: notice.event, ...notice.details }),
				]),
			);
		}
		sql.exec(
			"DELETE FROM outbox WHERE kind = 'nt' AND seq < (SELECT seq FROM outbox WHERE kind = 'nt' ORDER BY seq DESC LIMIT 1 OFFSET ?)",
			NOTICE_LIMIT - 1,
		);
		if (!app || !this.caughtUp(app)) return;
		notices.forEach((notice, index) => {
			this.send(app, {
				t: "nt",
				id: String(ids[index]),
				at: notice.at,
				replay: false,
				event: notice.event,
				...notice.details,
			});
		});
	}

	private expire(): void {
		const { sql } = this.state.storage;
		const retention = Number(this.env.RETENTION_MS ?? RETENTION_MS);
		const cutoff = nowMs() - retention;
		const expired = sql
			.exec(
				"SELECT at, payload FROM outbox WHERE kind = 'cb' AND stored < ? ORDER BY seq LIMIT ?",
				cutoff,
				NOTICE_LIMIT,
			)
			.toArray();
		sql.exec("DELETE FROM outbox WHERE stored < ?", cutoff);
		if (expired.length > 0) {
			console.log(`Dropped queued callbacks older than the retention period`);
		}
		this.addNotices(this.noticesFor("callback.expired", expired), false);
	}

	private async scheduleExpiry(): Promise<void> {
		const [row] = this.state.storage.sql
			.exec("SELECT MIN(stored) AS oldest FROM outbox")
			.toArray();
		if (row?.oldest === null || row?.oldest === undefined) return;
		const retention = Number(this.env.RETENTION_MS ?? RETENTION_MS);
		const due = Math.max(
			Number(row.oldest) + retention,
			nowMs() + ALARM_FLOOR_MS,
		);
		const current = await this.state.storage.getAlarm();
		if (current !== null && current <= due) return;
		await this.state.storage.setAlarm(due);
	}

	private flush(app: WebSocket, after = 0, through?: number): void {
		const { sql } = this.state.storage;
		if (through === undefined) {
			this.expire();
			through = Number(
				sql.exec("SELECT MAX(seq) AS seq FROM outbox").toArray()[0]?.seq ?? 0,
			);
		}
		const rows = sql
			.exec(
				"SELECT seq, id, at, kind, payload FROM outbox WHERE seq > ? ORDER BY seq LIMIT ?",
				after,
				REPLAY_BATCH,
			)
			.toArray();
		for (const row of rows) {
			const payload = JSON.parse(String(row.payload));
			if (row.kind === "cb") {
				const path = payload.u.split("?")[0];
				const policy = this.callbacks.get(payload.m + " " + path)?.relay;
				if (
					policy?.delivery !== "queue" ||
					!isAllowedIp(policy.allowedIps, payload.ip)
				)
					continue;
			}
			const base = {
				id: String(row.id),
				at: Number(row.at),
				replay: Number(row.seq) <= through,
			};
			this.send(
				app,
				row.kind === "cb"
					? { t: "cb", ...base, ...payload }
					: { t: "nt", ...base, ...payload },
			);
		}
		if (rows.length === REPLAY_BATCH) {
			this.send(app, { t: "next", after: Number(rows.at(-1)?.seq), through });
		} else {
			this.writeMeta("caught_up", this.generation(app));
		}
	}

	private async proxy(
		request: Request,
		url: URL,
		ip: string | null,
	): Promise<Response> {
		const target = `${url.pathname}${url.search}`;
		if (!this.app()) {
			this.addNotices(
				[
					{
						event: "page.while_down",
						details: { path: url.pathname, method: request.method, ip },
						at: nowMs(),
					},
				],
				false,
			);
			await this.scheduleExpiry();
			return appDown();
		}
		if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
			return this.proxySocket(request, target, ip);
		}

		const answer = await this.forward({
			method: request.method,
			target,
			headers: pairs(request.headers),
			ip,
			body: request.body,
			signal: request.signal,
		});
		return answer ?? appFailed("The app closed the connection.");
	}

	private async forward(input: {
		method: string;
		target: string;
		headers: HeaderPairs;
		ip: string | null;
		body: Uint8Array | ReadableStream<Uint8Array> | null;
		timeoutMs?: number;
		signal?: AbortSignal;
	}): Promise<Response | null> {
		const app = this.app();
		if (!app) return null;
		const id = crypto.randomUUID();
		const hasBody =
			input.body !== null &&
			!(input.body instanceof Uint8Array && input.body.byteLength === 0);

		const { promise: answered, resolve } =
			Promise.withResolvers<Response | null>();
		this.requests.set(id, {
			method: input.method,
			generation: this.generation(app),
			resolve,
			queue: Promise.resolve(),
		});
		const cancel = () => {
			const pending = this.requests.get(id);
			if (!pending) return;
			this.requests.delete(id);
			if (pending.writer) void pending.writer.abort().catch(() => {});
			resolve(null);
			const live = this.app();
			if (live) this.send(live, { t: "abort", id });
		};
		input.signal?.addEventListener("abort", cancel, { once: true });

		this.send(app, {
			t: "req",
			id,
			m: input.method,
			u: input.target,
			h: input.headers,
			ip: input.ip,
			end: !hasBody,
		});
		if (hasBody && input.body) void this.pump(app, id, input.body);

		if (input.timeoutMs === undefined) return answered;
		const completed = answered.then(async (response) => {
			if (!response?.body || response.status >= 500) return response;
			const init = {
				status: response.status,
				statusText: response.statusText,
				headers: response.headers,
				encodeBody: "manual",
			};
			try {
				return new Response(await response.arrayBuffer(), init);
			} catch {
				cancel();
				return null;
			}
		});
		const timer = Promise.withResolvers<null>();
		const handle = setTimeout(() => {
			cancel();
			timer.resolve(null);
		}, input.timeoutMs);
		try {
			return await Promise.race([completed, timer.promise]);
		} finally {
			clearTimeout(handle);
		}
	}

	private async pump(
		app: WebSocket,
		id: string,
		body: Uint8Array | ReadableStream<Uint8Array>,
	): Promise<void> {
		try {
			if (body instanceof Uint8Array) {
				for (
					let offset = 0;
					offset < body.byteLength;
					offset += BODY_CHUNK_BYTES
				) {
					this.send(app, {
						t: "rqb",
						id,
						d: toBase64(body.subarray(offset, offset + BODY_CHUNK_BYTES)),
					});
				}
			} else {
				const reader = body.getReader();
				for (;;) {
					const { done, value } = await reader.read();
					if (done) break;
					this.send(app, { t: "rqb", id, d: toBase64(value) });
				}
			}
			this.send(app, { t: "rqe", id });
		} catch {
			this.send(app, { t: "abort", id });
		}
	}

	private async proxySocket(
		request: Request,
		target: string,
		ip: string | null,
	): Promise<Response> {
		const app = this.app();
		if (!app) return appDown();
		const generation = this.generation(app);
		const id = crypto.randomUUID();
		const protocols = (request.headers.get("sec-websocket-protocol") ?? "")
			.split(",")
			.map((value) => value.trim())
			.filter(Boolean);

		const { promise: opened, resolve } = Promise.withResolvers<
			{ protocol: string } | { error: string }
		>();
		this.sockets.set(id, { generation, resolve });
		this.send(app, {
			t: "wso",
			id,
			u: target,
			h: pairs(request.headers),
			protocols,
			ip,
		});
		const timeout = setTimeout(
			() =>
				this.sockets
					.get(id)
					?.resolve({ error: "The app did not open the WebSocket in time." }),
			WEBSOCKET_OPEN_TIMEOUT_MS,
		);
		const outcome = await opened;
		clearTimeout(timeout);
		this.sockets.delete(id);
		if ("error" in outcome) return appFailed(outcome.error);

		const pair = new WebSocketPair();
		this.state.acceptWebSocket(pair[1], [
			`c:${id}`,
			`${GENERATION_TAG}${generation}`,
		]);
		const headers = new Headers();
		if (outcome.protocol)
			headers.set("sec-websocket-protocol", outcome.protocol);
		// SAFETY: Cloudflare Workers extends `ResponseInit` with `webSocket` for 101 upgrades.
		const upgradeInit = {
			status: 101,
			headers,
			webSocket: pair[0],
		} as ResponseInit;
		return new Response(null, upgradeInit);
	}

	async webSocketMessage(
		socket: WebSocket,
		message: string | ArrayBuffer,
	): Promise<void> {
		const tags = this.state.getTags(socket);
		if (tags.includes("app")) {
			if (message instanceof ArrayBuffer || this.app() !== socket) return;
			// SAFETY: only the authenticated app socket reaches this branch, sending `RelayToRelay` JSON frames.
			const frame = JSON.parse(message) as RelayToRelay;
			await this.fromApp(frame, socket);
			return;
		}
		const tag = tags.find((value) => value.startsWith("c:"));
		const app = this.app();
		if (!tag || !app || this.generation(app) !== this.generation(socket)) {
			closeQuietly(socket, 1011, "The app is not connected.");
			return;
		}
		const id = tag.slice(2);
		if (message instanceof ArrayBuffer) {
			this.send(app, {
				t: "wsm",
				id,
				d: toBase64(new Uint8Array(message)),
				bin: true,
			});
		} else {
			this.send(app, {
				t: "wsm",
				id,
				d: Buffer.from(message, "utf8").toString("base64"),
				bin: false,
			});
		}
	}

	async webSocketClose(
		socket: WebSocket,
		code: number,
		reason: string,
	): Promise<void> {
		const tags = this.state.getTags(socket);
		const generation = this.generation(socket);
		if (tags.includes("app")) {
			this.failPending("The app disconnected.", generation);
			for (const client of this.state.getWebSockets()) {
				if (
					client !== socket &&
					!this.state.getTags(client).includes("app") &&
					this.generation(client) === generation
				) {
					closeQuietly(client, 1012, "The app disconnected.");
				}
			}
			closeQuietly(socket, code, reason);
			return;
		}
		const tag = tags.find((value) => value.startsWith("c:"));
		const app = this.app();
		if (tag && app && this.generation(app) === generation) {
			this.send(app, { t: "wsc", id: tag.slice(2), code, reason });
		}
		closeQuietly(socket, code, reason);
	}

	async webSocketError(socket: WebSocket): Promise<void> {
		await this.webSocketClose(socket, 1011, "error");
	}

	private failPending(message: string, generation: number): void {
		for (const [id, pending] of this.requests) {
			if (pending.generation !== generation) continue;
			if (pending.writer) void pending.writer.abort(new Error(message));
			else pending.resolve(appFailed(message));
			this.requests.delete(id);
		}
		for (const [id, pending] of this.sockets) {
			if (pending.generation !== generation) continue;
			pending.resolve({ error: message });
			this.sockets.delete(id);
		}
	}

	private clientSocket(id: string): WebSocket | undefined {
		return this.state.getWebSockets(`c:${id}`)[0];
	}

	private async fromApp(frame: RelayToRelay, socket: WebSocket): Promise<void> {
		switch (frame.t) {
			case "next":
				this.flush(socket, frame.after, frame.through);
				return;
			case "ready":
				this.flush(socket);
				return;
			case "ack":
				this.state.storage.sql.exec(
					"DELETE FROM outbox WHERE id = ?",
					frame.id,
				);
				return;
			case "res":
				this.startResponse(frame);
				return;
			case "rsb": {
				const pending = this.requests.get(frame.id);
				const writer = pending?.writer;
				if (!pending || !writer) return;
				const bytes = fromBase64(frame.d);
				pending.queue = pending.queue
					.then(() => writer.write(bytes))
					.catch(() => {});
				return;
			}
			case "rse": {
				const pending = this.requests.get(frame.id);
				if (!pending) return;
				this.requests.delete(frame.id);
				const writer = pending.writer;
				if (writer) {
					await pending.queue;
					await writer.close().catch(() => {});
				}
				return;
			}
			case "rerr": {
				const pending = this.requests.get(frame.id);
				if (!pending) return;
				this.requests.delete(frame.id);
				if (pending.writer)
					await pending.writer.abort(new Error(frame.message));
				else pending.resolve(appFailed(frame.message));
				return;
			}
			case "wso-ok":
				this.sockets.get(frame.id)?.resolve({ protocol: frame.protocol });
				return;
			case "wso-err":
				this.sockets.get(frame.id)?.resolve({ error: frame.message });
				return;
			case "wsm": {
				const client = this.clientSocket(frame.id);
				if (!client) return;
				client.send(
					frame.bin
						? fromBase64(frame.d)
						: Buffer.from(frame.d, "base64").toString("utf8"),
				);
				return;
			}
			case "wsc": {
				const client = this.clientSocket(frame.id);
				if (client) closeQuietly(client, frame.code, frame.reason);
				return;
			}
		}
	}

	private startResponse(frame: Extract<RelayToRelay, { t: "res" }>): void {
		const pending = this.requests.get(frame.id);
		if (!pending) return;
		const headers = new Headers();
		for (const [name, value] of frame.h) headers.append(name, value);

		if (pending.method === "HEAD" || NO_BODY_STATUS.has(frame.s)) {
			this.requests.delete(frame.id);
			pending.resolve(
				new Response(null, {
					status: frame.s,
					statusText: frame.st,
					headers,
				}),
			);
			return;
		}

		const length = headers.get("content-length");
		const stream =
			length && /^\d+$/.test(length)
				? new FixedLengthStream(Number(length))
				: new TransformStream<Uint8Array, Uint8Array>();
		pending.writer = stream.writable.getWriter();
		// SAFETY: Cloudflare Workers extends `ResponseInit` with `encodeBody: "manual"` to preserve upstream encoding.
		const responseInit = {
			status: frame.s,
			statusText: frame.st,
			headers,
			encodeBody: "manual",
		} as ResponseInit;
		pending.resolve(new Response(stream.readable, responseInit));
	}
}

export default {
	fetch(request: Request, env: RelayEnv): Promise<Response> {
		const { hostname } = new URL(request.url);
		if (env.SENLY_RELAY_HOSTNAME && hostname !== env.SENLY_RELAY_HOSTNAME)
			return Promise.resolve(new Response("Not found.", { status: 404 }));
		const stub = env.RELAY.get(env.RELAY.idFromName(hostname));
		return stub.fetch(request);
	},
};
