import { createHmac } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import { get as httpGet } from "node:http";
import { gzipSync } from "node:zlib";

import { afterEach, describe, expect, it } from "vitest";
import { WebSocket as WsClient } from "ws";
import * as z from "zod";

import { realClock } from "@/core/context/clock";
import { startRelay, startStudioRelay } from "@/core/plugins/tunnel/client";
import {
	type RelayToApp,
	signFrame,
} from "@/core/plugins/tunnel/worker/protocol";

import type { ConnectedRelay, Origin, RelayWorker } from "./relay-harness";
import {
	bodies,
	callbackPolicy,
	validationPolicy,
	callback,
	connectHeaders,
	CONFIRMATION_PATH,
	connectRelay,
	KEY,
	respond,
	SAFARICOM_IP,
	startFakeRelay,
	startOrigin,
	startWorker,
	STK_PATH,
	until,
	VALIDATION_PATH,
} from "./relay-harness";

const cleanups: Array<() => Promise<void> | void> = [];
const ackFrameSchema = z.object({ t: z.literal("ack") });
const socketResponse = z.object({
	t: z.enum(["wso-ok", "wso-err"]),
	id: z.string(),
});

afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const worker = async (options?: Parameters<typeof startWorker>[0]) => {
	const started = await startWorker({ expose: "app", ...options });
	cleanups.push(() => started.dispose());
	return started;
};

const origin = async (...args: Parameters<typeof startOrigin>) => {
	const started = await startOrigin(...args);
	cleanups.push(() => started.close());
	return started;
};

const connect = async (
	relayWorker: RelayWorker,
	app: Origin,
	options?: { key?: string },
): Promise<ConnectedRelay> => {
	const connected = await connectRelay(relayWorker, app.url, options);
	cleanups.push(() => connected.relay.stop());
	return connected;
};

const appSocket = (
	relayWorker: RelayWorker,
	headers: Record<string, string> = connectHeaders(),
) => new WsClient(`ws://${relayWorker.url.host}/__senly/relay`, { headers });

const rejectedStatus = (socket: WsClient) =>
	new Promise<number>((done) =>
		socket.on("unexpected-response", (_request, response) =>
			done(response.statusCode ?? 0),
		),
	);

describe("Studio relay", () => {
	const token = Buffer.alloc(32, 7).toString("base64url");
	it("closes the local event stream when a Studio tab disconnects", async () => {
		const relayWorker = await worker({ expose: "studio" });
		const closed = Promise.withResolvers<void>();
		const app = await origin((_request, response) => {
			response.on("close", () => closed.resolve());
			response.writeHead(200, { "content-type": "text/event-stream" });
			response.write("data: connected\n\n");
		});
		const connector = startStudioRelay({
			url: relayWorker.url.origin,
			origin: app.url,
			key: KEY,
			token,
		});
		cleanups.push(() => connector.stop());
		await connector.ready;
		const controller = new AbortController();
		const response = await relayWorker.request("/api/studio/events", {
			signal: controller.signal,
		});
		const reader = response.body?.getReader();
		expect((await reader?.read())?.done).toBe(false);
		controller.abort();
		await reader?.cancel().catch(() => {});
		await closed.promise;
	});

	it("isolates the Studio API from callbacks, public app pages and browser credentials", async () => {
		const relayWorker = await worker({ expose: "studio" });
		const target = "/api/studio/domain/products/abc?expand=price";
		expect((await relayWorker.request(target)).status).toBe(503);
		const app = await origin(
			respond(200, "ok", {
				"set-cookie": "private=session",
				"x-studio-token": token,
			}),
		);
		const connector = startStudioRelay({
			url: relayWorker.url.origin,
			origin: app.url,
			key: KEY,
			token,
		});
		cleanups.push(() => connector.stop());
		await connector.ready;
		expect((await relayWorker.request("/admin")).status).toBe(404);
		expect((await relayWorker.request("/api/studio-other/foo")).status).toBe(
			404,
		);
		expect((await relayWorker.request("/api/studio/%2fadmin")).status).toBe(
			404,
		);
		expect((await callback(relayWorker, STK_PATH, {})).status).toBe(404);
		const response = await relayWorker.request(target, {
			method: "PUT",
			headers: {
				"content-type": "application/json",
				cookie: "CF_Authorization=private",
				authorization: "Bearer untrusted",
				"cf-access-jwt-assertion": "private",
				"x-studio-token": "untrusted",
				"last-event-id": "resume",
				origin: "https://studio.example.com",
			},
			body: '{"name":"Example"}',
		});
		expect(response.status).toBe(200);
		expect(await response.text()).toBe("ok");
		expect(response.headers.has("set-cookie")).toBe(false);
		expect(response.headers.has("x-studio-token")).toBe(false);
		expect(app.requests).toHaveLength(1);
		const request = app.requests[0]!;
		expect(request.url).toBe(target);
		expect(request.body.toString()).toBe('{"name":"Example"}');
		expect(request.headers).toMatchObject({
			"x-studio-token": token,
			host: new URL(app.url).host,
			"content-type": "application/json",
			"last-event-id": "resume",
		});
		for (const field of [
			"cookie",
			"authorization",
			"cf-access-jwt-assertion",
			"origin",
			"cf-connecting-ip",
		])
			expect(request.headers[field]).toBeUndefined();
	});

	it("limits a signed relay to Studio API requests even if the Worker sends other frames", async () => {
		const fake = await startFakeRelay();
		cleanups.push(() => fake.close());
		const app = await origin(
			respond(302, "", { location: "https://elsewhere.example.com" }),
		);
		const connector = startStudioRelay({
			url: fake.url,
			origin: app.url,
			key: KEY,
			token,
		});
		cleanups.push(() => connector.stop());
		await connector.ready;
		const frame = { t: "req", m: "GET", ip: null, h: [], end: true } as const;
		fake.send({
			...frame,
			h: [],
			id: "traversal",
			u: "/api/studio/%2e%2e/admin",
		});
		fake.send({
			t: "cb",
			id: "callback",
			at: 0,
			replay: false,
			kind: "event",
			m: "POST",
			u: "/admin",
			h: [],
			ip: null,
			d: "",
		});
		fake.send({
			t: "wso",
			id: "socket",
			u: "/api/studio/socket",
			protocols: [],
			h: [],
			ip: null,
		});
		fake.send({
			...frame,
			h: [
				["authorization", "Bearer api-key"],
				["x-studio-token", "forged"],
			],
			id: "redirect",
			u: "/api/studio/reference/proxy?url=example",
		});
		await until(() =>
			fake.received.some(
				(entry) =>
					z
						.object({ t: z.literal("rerr"), id: z.literal("redirect") })
						.safeParse(entry).success,
			),
		);
		expect(app.requests).toHaveLength(1);
		expect(app.requests[0]?.headers).toMatchObject({
			authorization: "Bearer api-key",
			"x-studio-token": token,
		});
		expect(app.sockets).toHaveLength(0);
	});
});

describe("pass-through while the app runs", () => {
	it("returns the page with the same status, headers and body, and sends the request unchanged", async () => {
		const relayWorker = await worker();
		const app = await origin((_request, response) => {
			response.writeHead(200, [
				["content-type", "text/html"],
				["x-app", "senly"],
				["set-cookie", "a=1; Path=/"],
				["set-cookie", "b=2; Path=/"],
			]);
			response.end("<h1>Checkout</h1>");
		});
		await connect(relayWorker, app);

		const response = await relayWorker.request("/checkout/abc?lang=sw", {
			headers: { "x-custom": "yes", accept: "text/html" },
		});

		expect(response.status).toBe(200);
		expect(await response.text()).toBe("<h1>Checkout</h1>");
		expect(response.headers.get("x-app")).toBe("senly");
		expect(response.headers.getSetCookie()).toEqual([
			"a=1; Path=/",
			"b=2; Path=/",
		]);
		const [seen] = app.requests;
		expect(seen?.method).toBe("GET");
		expect(seen?.url).toBe("/checkout/abc?lang=sw");
		expect(seen?.headers["x-custom"]).toBe("yes");
		expect(seen?.headers.accept).toBe("text/html");
		expect(seen?.headers["cf-connecting-ip"]).toBe("203.0.113.9");
		expect(seen?.headers.host).toBe(relayWorker.url.host);
	});

	it("forwards scoped webhooks byte for byte and returns the verifier's status", async () => {
		const webhook = "/api/billing/scopes/abc123/providers/store/webhook";
		const relayWorker = await worker({
			expose: "callbacks",
			callbacks: [
				{ path: webhook, kind: "event", relay: { delivery: "forward" } },
			],
		});
		const sign = (payload: string | Uint8Array) =>
			createHmac("sha512", "test-key").update(payload).digest("hex");
		const app = await origin((request, response) => {
			response.writeHead(
				sign(request.body) === request.headers["x-paystack-signature"]
					? 200
					: 403,
			);
			response.end();
		});
		await connect(relayWorker, app);
		const path = webhook + "?test=one%2Btwo";
		const body = '{ "event": "charge.success", "note": "Café" }\n';
		const send = (value: string) =>
			relayWorker.request(path, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					"x-paystack-signature": sign(body),
				},
				body: value,
			});
		expect((await send(body.trim())).status).toBe(403);
		expect((await send(body)).status).toBe(200);
		expect(app.requests.map((r) => r.url)).toEqual([path, path]);
		expect(app.requests[1]?.headers["cf-connecting-ip"]).toBe("203.0.113.9");
	});

	it("keeps the method, request body and non-200 statuses", async () => {
		const relayWorker = await worker();
		const app = await origin((request, response) => {
			if (request.url === "/missing")
				return respond(404, "nope")(request, response);
			if (request.url === "/moved") {
				return respond(302, "", { location: "/elsewhere" })(request, response);
			}
			response.writeHead(201, { "content-type": "application/json" });
			response.end(request.body);
		});
		await connect(relayWorker, app);

		const created = await relayWorker.request("/api/items", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: '{"name":"plan"}',
		});
		expect(created.status).toBe(201);
		expect(await created.text()).toBe('{"name":"plan"}');
		expect(app.requests[0]?.method).toBe("POST");
		expect(app.requests[0]?.headers["content-type"]).toBe("application/json");

		const missing = await relayWorker.request("/missing");
		expect(missing.status).toBe(404);
		expect(await missing.text()).toBe("nope");

		const moved = await relayWorker.request("/moved", { redirect: "manual" });
		expect(moved.status).toBe(302);
		expect(moved.headers.get("location")).toBe("/elsewhere");
	});

	it("carries a 300 KB request body and response body intact", async () => {
		const relayWorker = await worker();
		const app = await origin((request, response) => {
			response.writeHead(200, {
				"content-length": String(request.body.length),
			});
			response.end(request.body);
		});
		await connect(relayWorker, app);
		const payload = Buffer.alloc(300_000, "senly-");

		const response = await relayWorker.request("/upload", {
			method: "POST",
			body: payload,
		});

		expect(Buffer.from(await response.arrayBuffer()).equals(payload)).toBe(
			true,
		);
	});

	it("streams a response chunk by chunk before the app finishes it", async () => {
		const relayWorker = await worker();
		const gate = Promise.withResolvers<void>();
		const app = await origin(async (_request, response) => {
			response.writeHead(200, { "content-type": "text/event-stream" });
			response.write("data: one\n\n");
			await gate.promise;
			response.end("data: two\n\n");
		});
		await connect(relayWorker, app);

		const response = await relayWorker.request("/events");
		const reader = response.body?.getReader();
		const first = await reader?.read();
		expect(new TextDecoder().decode(first?.value)).toBe("data: one\n\n");
		gate.resolve();
		const second = await reader?.read();
		expect(new TextDecoder().decode(second?.value)).toBe("data: two\n\n");
	});

	it("passes a gzip response through with its content-encoding header", async () => {
		const relayWorker = await worker();
		const gzipped = gzipSync("compressed page");
		const app = await origin((_request, response) => {
			response.writeHead(200, {
				"content-encoding": "gzip",
				"content-length": String(gzipped.length),
			});
			response.end(gzipped);
		});
		await connect(relayWorker, app);

		const raw = await new Promise<{
			headers: IncomingHttpHeaders;
			body: Buffer;
		}>((done, fail) => {
			httpGet(
				new URL("/page", relayWorker.url),
				{
					headers: {
						"accept-encoding": "gzip",
						"cf-connecting-ip": "203.0.113.9",
					},
				},
				async (response) => {
					const chunks: Buffer[] = [];
					for await (const chunk of response) {
						chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
					}
					done({ headers: response.headers, body: Buffer.concat(chunks) });
				},
			).on("error", fail);
		});

		expect(raw.headers["content-encoding"]).toBe("gzip");
		expect(raw.body.toString("hex")).toBe(gzipped.toString("hex"));
		expect(app.requests[0]?.headers["accept-encoding"]).toContain("gzip");
	});

	it("answers HEAD with the app's content-length and no body", async () => {
		const relayWorker = await worker();
		const app = await origin((_request, response) => {
			response.writeHead(200, { "content-length": "42" });
			response.end();
		});
		await connect(relayWorker, app);

		const response = await relayWorker.request("/page", { method: "HEAD" });

		expect(response.status).toBe(200);
		expect(response.headers.get("content-length")).toBe("42");
		expect(await response.text()).toBe("");
	});

	it("upgrades a WebSocket and relays text, binary and the chosen sub-protocol", async () => {
		const relayWorker = await worker();
		const app = await origin(respond(200));
		await connect(relayWorker, app);

		const socket = new WebSocket(
			`ws://${relayWorker.url.host}/ws/echo?room=1`,
			["chat"],
		);
		socket.binaryType = "arraybuffer";
		const messages: unknown[] = [];
		socket.addEventListener("message", (event) => messages.push(event.data));
		await new Promise<void>((done, fail) => {
			socket.addEventListener("open", () => done());
			socket.addEventListener("error", () => fail(new Error("upgrade failed")));
		});
		expect(socket.protocol).toBe("chat");

		socket.send("hello");
		socket.send(new Uint8Array([1, 2, 3]));
		await until(() => messages.length === 2);

		expect(messages[0]).toBe("hello");
		expect(messages[1]).toBeInstanceOf(ArrayBuffer);
		if (!(messages[1] instanceof ArrayBuffer)) {
			throw new Error("expected binary ArrayBuffer message");
		}
		expect([...new Uint8Array(messages[1])]).toEqual([1, 2, 3]);
		expect(app.sockets[0]?.url).toBe("/ws/echo?room=1");
		const closed = new Promise<void>((done) =>
			socket.addEventListener("close", () => done()),
		);
		socket.close(1000, "bye");
		await closed;
	});
});

describe("the app is not running", () => {
	it("answers a page request with a page saying the app is not running", async () => {
		const relayWorker = await worker();

		const response = await relayWorker.request("/pay/abc");

		expect(response.status).toBe(503);
		expect(response.headers.get("content-type")).toContain("text/html");
		expect(await response.text()).toContain("The app is not running");
	});

	it("refuses a WebSocket upgrade with the same 503", async () => {
		const relayWorker = await worker();
		const socket = new WsClient(`ws://${relayWorker.url.host}/ws`);

		const status = await new Promise<number>((done) => {
			socket.on("unexpected-response", (_request, response) =>
				done(response.statusCode ?? 0),
			);
		});

		expect(status).toBe(503);
	});

	it("reports the page requests that arrived while it was down once the app connects", async () => {
		const relayWorker = await worker();
		const app = await origin(respond(200));
		const before = Date.now();
		await relayWorker.request("/pay/abc?x=1");
		const after = Date.now();

		const { notices } = await connect(relayWorker, app);
		await until(() => notices.length === 1);

		expect(notices[0]).toMatchObject({
			event: "page.while_down",
			method: "GET",
			path: "/pay/abc",
			ip: "203.0.113.9",
		});
		expect(notices[0]?.arrivedAt).toBeGreaterThanOrEqual(before);
		expect(notices[0]?.arrivedAt).toBeLessThanOrEqual(after);
	});
});

describe("callbacks while the app is down", () => {
	it("answers Safaricom at once and replays the callback after the app starts with its first arrival time", async () => {
		const relayWorker = await worker();
		const before = Date.now();

		const accepted = await callback(relayWorker, STK_PATH, { Body: { id: 1 } });
		const arrived = Date.now();
		expect(accepted.status).toBe(200);
		expect(await accepted.json()).toEqual({
			ResultCode: 0,
			ResultDesc: "Accepted",
		});

		await new Promise((done) => setTimeout(done, 150));
		const app = await origin(respond(200, "{}"));
		const { notices } = await connect(relayWorker, app);
		await until(() => app.requests.length === 1);
		await until(() =>
			notices.some((notice) => notice.event === "callback.replayed"),
		);

		expect(app.requests[0]?.method).toBe("POST");
		expect(app.requests[0]?.url).toBe(STK_PATH);
		expect(app.requests[0]?.headers["cf-connecting-ip"]).toBe(SAFARICOM_IP);
		expect(bodies(app)).toEqual([{ Body: { id: 1 } }]);
		const queued = notices.find((notice) => notice.event === "callback.queued");
		const replayed = notices.find(
			(notice) => notice.event === "callback.replayed",
		);
		expect(queued?.path).toBe(STK_PATH);
		expect(replayed).toMatchObject({ path: STK_PATH, kind: "stk" });
		expect(replayed?.arrivedAt).toBeGreaterThanOrEqual(before);
		expect(replayed?.arrivedAt).toBeLessThanOrEqual(arrived);
		expect(
			Date.now() - (replayed?.arrivedAt ?? Date.now()),
		).toBeGreaterThanOrEqual(150);
	});

	it("replays callbacks in arrival order, one at a time", async () => {
		const relayWorker = await worker();
		for (const id of [1, 2, 3]) {
			await callback(relayWorker, id === 2 ? CONFIRMATION_PATH : STK_PATH, {
				id,
			});
		}
		let running = 0;
		let overlapped = false;
		const app = await origin(async (_request, response) => {
			running += 1;
			if (running > 1) overlapped = true;
			await new Promise((done) => setTimeout(done, 80));
			running -= 1;
			response.writeHead(200);
			response.end("{}");
		});

		await connect(relayWorker, app);
		await until(() => app.requests.length === 3);

		expect(bodies(app)).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
		expect(app.requests[1]?.url).toBe(CONFIRMATION_PATH);
		expect(overlapped).toBe(false);
	});

	it("delivers the full backlog before callbacks that arrive during recovery", async () => {
		const relayWorker = await worker({ expose: "callbacks" });
		const backlog = Array.from({ length: 40 }, (_, id) => ({ id }));
		for (const event of backlog) {
			const accepted = await callback(relayWorker, STK_PATH, event);
			expect(accepted.status).toBe(200);
			await accepted.text();
		}
		const resume = Promise.withResolvers<void>();
		const app = await origin(async (_request, response) => {
			await resume.promise;
			response.end("ok");
		});
		await connect(relayWorker, app);
		await until(() => app.requests.length === 1);
		const fresh = { id: 40 };
		const accepted = await callback(relayWorker, STK_PATH, fresh);
		await accepted.text();
		resume.resolve();
		await until(() => app.requests.length >= backlog.length + 1);
		expect(bodies(app)).toEqual([...backlog, fresh]);
	});

	it("does not replay a callback again after the app acknowledged it", async () => {
		const relayWorker = await worker();
		await callback(relayWorker, STK_PATH, { id: 1 });
		const app = await origin(respond(200, "{}"));
		const first = await connect(relayWorker, app);
		await until(() => app.requests.length === 1);
		await until(() =>
			first.notices.some((notice) => notice.event === "callback.replayed"),
		);
		await new Promise((done) => setTimeout(done, 200));
		await first.relay.stop();

		const second = await connect(relayWorker, app);
		await new Promise((done) => setTimeout(done, 500));

		expect(app.requests).toHaveLength(1);
		expect(second.notices).toEqual([]);
	});

	it("delivers a callback live, without a replay notice, while the app runs", async () => {
		const relayWorker = await worker();
		const app = await origin(respond(200, "{}"));
		const { notices } = await connect(relayWorker, app);

		const response = await callback(relayWorker, STK_PATH, { id: 7 });
		await until(() => app.requests.length === 1);

		expect(response.status).toBe(200);
		expect(bodies(app)).toEqual([{ id: 7 }]);
		expect(notices).toEqual([]);
	});

	it("waits for the local server to start before it forwards a replayed callback", async () => {
		const relayWorker = await worker();
		await callback(relayWorker, STK_PATH, { id: 1 });
		const probe = await startOrigin(respond(200));
		const { port } = probe;
		await probe.close();
		const connected = startRelay({
			url: relayWorker.url.href,
			key: KEY,
			origin: `http://127.0.0.1:${port}`,
			onNotice: () => {},
		});
		cleanups.push(() => connected.stop());
		await connected.ready;
		await new Promise((done) => setTimeout(done, 600));

		const app = await origin(respond(200, "{}"), port);
		await until(() => app.requests.length === 1);

		expect(bodies(app)).toEqual([{ id: 1 }]);
	});

	it.each([429, 500])(
		"keeps a callback the app answered with a %i and delivers it again on the next connection",
		async (status) => {
			const relayWorker = await worker();
			await callback(relayWorker, STK_PATH, { id: 1 });
			const failing = await origin(respond(status));
			const first = await connect(relayWorker, failing);
			await until(() => failing.requests.length === 1);
			await new Promise((done) => setTimeout(done, 200));
			await first.relay.stop();

			const healthy = await origin(respond(200, "{}"));
			await connect(relayWorker, healthy);
			await until(() => healthy.requests.length === 1);

			expect(bodies(healthy)).toEqual([{ id: 1 }]);
		},
	);

	it("drops a queued callback older than the retention period and reports it", async () => {
		const retentionMs = 1_000;
		const relayWorker = await worker({ retentionMs });
		const app = await origin(respond(200, "{}"));
		await callback(relayWorker, STK_PATH, { id: 1 });
		// Reconnect after the callback expires, while its expiry notice is still retained.
		await new Promise((done) => setTimeout(done, retentionMs + 100));

		const { notices } = await connect(relayWorker, app);
		await until(() =>
			notices.some((notice) => notice.event === "callback.expired"),
		);
		await new Promise((done) => setTimeout(done, 300));

		expect(app.requests).toHaveLength(0);
		expect(
			notices.find((notice) => notice.event === "callback.expired"),
		).toMatchObject({
			path: STK_PATH,
			kind: "stk",
		});
	});
});

describe("duplicate replay", () => {
	it("redelivers a callback the app never acknowledged with the same id", async () => {
		const relayWorker = await worker();
		await callback(relayWorker, STK_PATH, { id: 1 });
		const ids: string[] = [];
		for (const _attempt of [1, 2]) {
			const socket = appSocket(relayWorker);
			await new Promise<void>((done) => socket.on("open", () => done()));
			socket.send(JSON.stringify({ t: "ready" }));
			const frame = await new Promise<string>((done) =>
				socket.on("message", (data) => {
					const text = String(data);
					if (text.includes('"t":"cb"')) done(text);
				}),
			);
			ids.push(JSON.parse(frame.slice(frame.indexOf(".") + 1)).id);
			expect(frame).toContain('"replay":true');
			socket.close();
			await new Promise((done) => setTimeout(done, 100));
		}

		expect(ids[0]).toBe(ids[1]);
	});

	it("forwards a callback id once when the relay sends it twice and acknowledges both", async () => {
		const fake = await startFakeRelay();
		cleanups.push(() => fake.close());
		const app = await origin(respond(200, "{}"));
		const relay = startRelay({
			url: fake.url,
			key: KEY,
			origin: app.url,
		});
		cleanups.push(() => relay.stop());
		await fake.connected;
		const frame: RelayToApp = {
			t: "cb",
			id: "cb-1",
			at: Date.now() - 1000,
			replay: true,
			kind: "stk",
			m: "POST",
			u: STK_PATH,
			h: [
				["host", "localhost"],
				["content-type", "application/json"],
			],
			d: Buffer.from('{"id":1}').toString("base64"),
			ip: SAFARICOM_IP,
		};

		fake.send(frame);
		fake.send(frame);
		await until(
			() =>
				fake.received.filter((m) => ackFrameSchema.safeParse(m).success)
					.length === 2,
		);

		expect(app.requests).toHaveLength(1);
	});
});

describe("source IP check", () => {
	it("refuses a callback from an address Safaricom does not publish and reports its IP and path", async () => {
		const relayWorker = await worker();

		const refused = await callback(
			relayWorker,
			STK_PATH,
			{ id: 1 },
			"203.0.113.50",
		);
		expect(refused.status).toBe(403);

		const app = await origin(respond(200, "{}"));
		const { notices } = await connect(relayWorker, app);
		await until(() => notices.length === 1);
		expect(notices[0]).toMatchObject({
			event: "callback.refused",
			ip: "203.0.113.50",
			path: STK_PATH,
			method: "POST",
		});
		await new Promise((done) => setTimeout(done, 300));
		expect(app.requests).toHaveLength(0);
	});

	it("reports a refused callback at once while the app is connected", async () => {
		const relayWorker = await worker();
		const app = await origin(respond(200, "{}"));
		const { notices } = await connect(relayWorker, app);

		await callback(relayWorker, CONFIRMATION_PATH, { id: 1 }, "198.51.100.4");
		await until(() => notices.length === 1);

		expect(notices[0]).toMatchObject({
			event: "callback.refused",
			ip: "198.51.100.4",
			path: CONFIRMATION_PATH,
		});
		expect(app.requests).toHaveLength(0);
	});

	it("accepts a Safaricom address written as an IPv4-mapped IPv6 address", async () => {
		const relayWorker = await worker();

		const response = await callback(
			relayWorker,
			STK_PATH,
			{ id: 1 },
			`::ffff:${SAFARICOM_IP}`,
		);

		expect(response.status).toBe(200);
	});

	it("refuses an undeclared method on a registered callback path even when the whole app is public", async () => {
		const relayWorker = await worker();
		const app = await origin(respond(200, "page"));
		await connect(relayWorker, app);

		const response = await relayWorker.request(STK_PATH, {
			ip: "203.0.113.50",
		});

		expect(response.status).toBe(404);
		expect(app.requests).toHaveLength(0);
	});
});

describe("test-clock paths", () => {
	it("forwards an allowed checkout path and refuses every test-clock path with a 404", async () => {
		const relayWorker = await worker();
		const app = await origin(respond(200, "page"));
		await connect(relayWorker, app);

		const allowed = await relayWorker.request("/checkout/abc");
		expect(allowed.status).toBe(200);
		expect(app.requests).toHaveLength(1);

		const refused = [
			["/test_clocks", "POST"],
			["/test_clocks", "GET"],
			["/test_clocks/", "GET"],
			["/test_clocks/clk_1", "DELETE"],
			["/test_clocks/clk_1/advance", "POST"],
			["/test_clocks/clk_1/transfers", "POST"],
			["/api/v1/test_clocks", "POST"],
			["/api/v1/test_clocks/clk_1/outcomes", "GET"],
			["/api//test_clocks", "GET"],
			["/api/Test_Clocks", "GET"],
			["/api/test%5Fclocks", "GET"],
		] as const;
		for (const [path, method] of refused) {
			const response = await relayWorker.request(path, { method });
			expect(response.status, `${method} ${path}`).toBe(404);
		}
		expect(app.requests).toHaveLength(1);
	});

	it("still forwards a path that only contains the text test_clocks inside a longer segment", async () => {
		const relayWorker = await worker();
		const app = await origin(respond(200, "page"));
		await connect(relayWorker, app);

		const response = await relayWorker.request("/my_test_clocks_page");

		expect(response.status).toBe(200);
		expect(app.requests).toHaveLength(1);
	});
});

describe("signature check", () => {
	it("refuses a relay connection signed with another key", async () => {
		const relayWorker = await worker();
		const socket = appSocket(relayWorker, connectHeaders("AAAA"));

		expect(await rejectedStatus(socket)).toBe(401);
	});

	it("refuses a relay connection whose timestamp is older than 30 seconds", async () => {
		const relayWorker = await worker();
		const socket = appSocket(
			relayWorker,
			connectHeaders(KEY, realClock.now().getTime() - 40_000),
		);

		expect(await rejectedStatus(socket)).toBe(401);
	});

	it("refuses a connection that repeats a signature the relay already accepted", async () => {
		const relayWorker = await worker();
		const headers = connectHeaders();
		const first = appSocket(relayWorker, headers);
		await new Promise<void>((done) => first.on("open", () => done()));

		expect(await rejectedStatus(appSocket(relayWorker, headers))).toBe(401);
		first.close();
	});

	it("refuses a connection that is older than the last accepted one", async () => {
		const relayWorker = await worker();
		const now = realClock.now().getTime();
		const first = appSocket(relayWorker, connectHeaders(KEY, now));
		await new Promise<void>((done) => first.on("open", () => done()));

		expect(
			await rejectedStatus(
				appSocket(relayWorker, connectHeaders(KEY, now - 1000)),
			),
		).toBe(401);
		first.close();
	});

	it("ignores a signature that arrives in the URL instead of the header", async () => {
		const relayWorker = await worker();
		const [name, value] = Object.entries(connectHeaders())[0] ?? [];
		const socket = new WsClient(
			`ws://${relayWorker.url.host}/__senly/relay?${name}=${value}`,
		);

		expect(await rejectedStatus(socket)).toBe(401);
	});

	it("drops a relayed message with a wrong or altered signature and processes a valid one", async () => {
		const fake = await startFakeRelay();
		cleanups.push(() => fake.close());
		const app = await origin(respond(200, "{}"));
		const warnings: string[] = [];
		const relay = startRelay({
			url: fake.url,
			key: KEY,
			origin: app.url,
			logger: {
				info: () => {},
				warn: (m) => warnings.push(m),
				error: () => {},
			},
		});
		cleanups.push(() => relay.stop());
		await fake.connected;
		const frame = {
			t: "req",
			id: "r1",
			m: "GET",
			u: "/health",
			h: [["host", "localhost"]],
			ip: null,
			end: true,
		} satisfies RelayToApp;

		fake.send(frame, "AAAA");
		const signed = signFrame(KEY, frame);
		fake.sendRaw(signed.replace('"u":"/health"', '"u":"/admin"'));
		fake.sendRaw(`${frame.id}`);
		await until(() => warnings.length === 3);
		expect(app.requests).toHaveLength(0);

		fake.send(frame);
		await until(() => app.requests.length === 1);

		expect(app.requests[0]?.url).toBe("/health");
	});
});

describe("callback validation", () => {
	it("returns the connected app's rejection for a custom validation route", async () => {
		const path = "/custom/provider/check";
		const relayWorker = await worker({
			callbacks: [validationPolicy(path)],
		});
		const app = await origin((_request, response) => {
			response.writeHead(200, { "content-type": "application/json" });
			response.end('{"ResultCode":"C2B00011","ResultDesc":"Rejected"}');
		});
		await connect(relayWorker, app);

		const response = await callback(relayWorker, path, {
			TransID: "A1",
		});

		expect(await response.json()).toEqual({
			ResultCode: "C2B00011",
			ResultDesc: "Rejected",
		});
		expect(app.requests[0]?.headers["cf-connecting-ip"]).toBe(SAFARICOM_IP);
		expect(bodies(app)).toEqual([{ TransID: "A1" }]);
	});

	it("returns the app's accept while the app is connected and does not queue it", async () => {
		const relayWorker = await worker();
		const app = await origin((_request, response) => {
			response.writeHead(200, { "content-type": "application/json" });
			response.end('{"ResultCode":"0","ResultDesc":"Accepted"}');
		});
		const first = await connect(relayWorker, app);

		const response = await callback(relayWorker, VALIDATION_PATH, {
			TransID: "A2",
		});
		expect(await response.json()).toEqual({
			ResultCode: "0",
			ResultDesc: "Accepted",
		});
		await first.relay.stop();
		await new Promise((done) => setTimeout(done, 200));

		await connect(relayWorker, app);
		await new Promise((done) => setTimeout(done, 500));
		expect(app.requests).toHaveLength(1);
	});

	it.each(["offline", "failed"])(
		"returns a rejection without replay when the app is %s",
		async (state) => {
			const relayWorker = await worker();
			const failing =
				state === "failed"
					? await connect(relayWorker, await origin(respond(500)))
					: null;
			const response = await callback(relayWorker, VALIDATION_PATH, {
				TransID: "A3",
			});
			expect(await response.json()).toEqual({
				ResultCode: "C2B00011",
				ResultDesc: "Rejected",
			});
			await failing?.relay.stop();
			await callback(relayWorker, STK_PATH, { id: 1 });
			const app = await origin(respond(200));
			await connect(relayWorker, app);
			await until(() => app.requests.some((r) => r.url === STK_PATH));
			expect(bodies(app)).toEqual([{ id: 1 }]);
		},
	);

	it("rejects an incomplete decision when the application sends headers and stalls", async () => {
		const relayWorker = await worker();
		const app = await origin((_request, response) => {
			response.writeHead(200, { "content-type": "application/json" });
			response.write('{"ResultCode":"0"');
		});
		await connect(relayWorker, app);
		const response = await callback(relayWorker, VALIDATION_PATH, {
			TransID: "A4",
		});
		expect(await response.json()).toEqual({
			ResultCode: "C2B00011",
			ResultDesc: "Rejected",
		});
	}, 12000);

	it("returns 503 when a validation has no provider rejection body and the app is offline", async () => {
		const relayWorker = await worker({
			callbacks: [
				{
					path: "/validate",
					kind: "validation",
					relay: { delivery: "validation" },
				},
			],
		});
		expect((await callback(relayWorker, "/validate", {})).status).toBe(503);
	});
});

describe("callback-only access", () => {
	it("matches exact routes and forwards a browser redirect without queuing a return", async () => {
		const path = "/api/billing/scopes/abc/providers/merchant/checkout";
		const relayWorker = await startWorker({
			callbacks: [
				callbackPolicy(path),
				{ path, kind: "return", relay: { delivery: "return" } },
			],
		});
		cleanups.push(() => relayWorker.dispose());
		expect((await relayWorker.request(path)).status).toBe(503);
		const app = await origin(
			respond(303, "", { location: "https://store.example/receipt" }),
		);
		await connect(relayWorker, app);
		for (const target of [
			"/dashboard",
			path + "/",
			path.replace("abc", "other"),
		])
			expect((await relayWorker.request(target)).status).toBe(404);
		expect((await relayWorker.request(path, { method: "PUT" })).status).toBe(
			404,
		);
		expect((await callback(relayWorker, path, "", "203.0.113.9")).status).toBe(
			403,
		);
		const url = path + "?state=a%2Bb";
		const res = await relayWorker.request(url, { redirect: "manual" });
		expect(res.status).toBe(303);
		expect(res.headers.get("location")).toBe("https://store.example/receipt");
		expect(app.requests.map((r) => r.url)).toEqual([url]);
	});

	it("only acknowledges callback bodies that fit the local intake limit", async () => {
		const relayWorker = await worker();
		const send = (size: number) =>
			relayWorker.request(STK_PATH, {
				method: "POST",
				ip: SAFARICOM_IP,
				body: "x".repeat(size),
			});
		expect((await send(65_537)).status).toBe(413);
		expect((await send(65_536)).status).toBe(200);
		const app = await origin(respond(200));
		await connect(relayWorker, app);
		await until(() => app.requests.length > 0);
		expect(app.requests.map((r) => r.body.byteLength)).toEqual([65_536]);
	});
});

describe("keep-alive", () => {
	it("answers a ping on the relay connection with a pong", async () => {
		const relayWorker = await worker();
		const socket = appSocket(relayWorker);
		await new Promise<void>((done) => socket.on("open", () => done()));
		const reply = new Promise<string>((done) =>
			socket.on("message", (data) => done(String(data))),
		);

		socket.send("ping");

		expect(await reply).toBe("pong");
		socket.close();
	});
});

describe("local WebSocket path", () => {
	it("refuses a browser path that starts with two slashes and never connects to the host in it", async () => {
		const relayWorker = await worker();
		const app = await origin(respond(200));
		const other = await origin(respond(200));
		await connect(relayWorker, app);

		const socket = new WsClient(
			`ws://${relayWorker.url.host}//127.0.0.1:${other.port}/`,
		);

		expect(await rejectedStatus(socket)).toBe(502);
		expect(other.sockets).toHaveLength(0);
		expect(app.sockets).toHaveLength(0);
	});

	it("opens a WebSocket only for a path with exactly one leading slash", async () => {
		const fake = await startFakeRelay();
		cleanups.push(() => fake.close());
		const app = await origin(respond(200));
		const other = await origin(respond(200));
		const relay = startRelay({ url: fake.url, key: KEY, origin: app.url });
		cleanups.push(() => relay.stop());
		await fake.connected;
		const open = (id: string, u: string) =>
			fake.send({
				t: "wso",
				id,
				u,
				h: [["host", "localhost"]],
				protocols: [],
				ip: null,
			});

		open("a", `//127.0.0.1:${other.port}/`);
		open("b", `/\\127.0.0.1:${other.port}/`);
		open("c", `127.0.0.1:${other.port}/`);
		open("d", "/live?room=1");
		const replies = () =>
			fake.received.flatMap((frame) => {
				const result = socketResponse.safeParse(frame);
				return result.success ? [result.data] : [];
			});
		await until(() => replies().length >= 4);
		const byId = Object.fromEntries(
			replies().map((frame) => [frame.id, frame]),
		);
		expect(byId.a).toMatchObject({ t: "wso-err" });
		expect(byId.b).toMatchObject({ t: "wso-err" });
		expect(byId.c).toMatchObject({ t: "wso-err" });
		expect(byId.d).toMatchObject({ t: "wso-ok" });
		expect(other.sockets).toHaveLength(0);
		expect(app.sockets.map((socket) => socket.url)).toEqual(["/live?room=1"]);
	});
});

describe("one relay per hostname", () => {
	it("keeps the connected app of one hostname away from the requests of another", async () => {
		const relayWorker = await worker();
		const app = await origin(respond(200, "page"));
		await connect(relayWorker, app);

		const same = await relayWorker.request("/page");
		const other = await relayWorker.requestAs("other.example.test", "/page");

		expect(await same.text()).toBe("page");
		expect(other.status).toBe(503);
	});
});

describe("expiry without a connection", () => {
	it("removes callbacks and notices older than the retention period although the app never connects", async () => {
		const relayWorker = await worker({ retentionMs: 100 });
		await callback(relayWorker, STK_PATH, { id: 1 });
		await relayWorker.request("/pay/abc");
		await new Promise((done) => setTimeout(done, 2500));

		const app = await origin(respond(200, "{}"));
		const { notices } = await connect(relayWorker, app);
		await new Promise((done) => setTimeout(done, 500));

		expect(app.requests).toHaveLength(0);
		expect(notices).toEqual([]);
	});
});

describe("queue limit", () => {
	it("refuses new callbacks with 503 when full and replays every accepted event across batches", async () => {
		const relayWorker = await worker({ maxQueued: 40 });
		const accepted = Array.from({ length: 40 }, (_, index) => ({
			id: index + 1,
		}));
		for (const body of accepted)
			expect((await callback(relayWorker, STK_PATH, body)).status).toBe(200);
		for (const id of [41, 42])
			expect((await callback(relayWorker, STK_PATH, { id })).status).toBe(503);
		const app = await origin(respond(200, "{}"));

		const { notices } = await connect(relayWorker, app);
		await until(() => app.requests.length === 40);

		expect(bodies(app)).toEqual(accepted);
		await until(
			() =>
				notices.filter((notice) => notice.event === "callback.dropped")
					.length === 2,
		);
	});
});

describe("refused connection", () => {
	it("answers a stale timestamp with a body that names the cause", async () => {
		const relayWorker = await worker();
		const now = realClock.now().getTime();
		const first = appSocket(relayWorker, connectHeaders(KEY, now));
		await new Promise<void>((done) => first.on("open", () => done()));

		const response = await fetch(new URL("/__senly/relay", relayWorker.url), {
			headers: connectHeaders(KEY, now - 1000),
		});

		expect(response.status).toBe(401);
		expect(await response.text()).toContain(
			"not newer than the last accepted connection",
		);
		first.close();
	});

	it("answers a wrong signature with a different cause", async () => {
		const relayWorker = await worker();

		const response = await fetch(new URL("/__senly/relay", relayWorker.url), {
			headers: connectHeaders("AAAA"),
		});

		expect(response.status).toBe(401);
		expect(await response.text()).toContain("the signature is wrong");
	});

	it("makes the app log the cause, not only that it will reconnect", async () => {
		const relayWorker = await worker();
		const app = await origin(respond(200));
		const ahead = appSocket(
			relayWorker,
			connectHeaders(KEY, realClock.now().getTime() + 20_000),
		);
		await new Promise<void>((done) => ahead.on("open", () => done()));
		const warnings: string[] = [];
		const relay = startRelay({
			url: relayWorker.url.href,
			key: KEY,
			origin: app.url,
			readyTimeoutMs: 500,
			logger: {
				info: () => {},
				warn: (m) => warnings.push(m),
				error: () => {},
			},
		});
		cleanups.push(() => relay.stop());
		relay.ready.catch(() => {});

		await until(() =>
			warnings.some((message) =>
				message.includes("not newer than the last accepted connection"),
			),
		);

		expect(
			warnings.some((message) => message.includes("reconnecting in")),
		).toBe(true);
		ahead.close();
	});
});

describe("plugin callbacks", () => {
	const SPLIT_RESULT_PATH = "/api/senly/splits/callbacks/mobile-money/result";

	it("keeps each callback's source IPs and response separate", async () => {
		const other = {
			path: "/custom/events",
			kind: "event" as const,
			relay: {
				delivery: "queue" as const,
				allowedIps: ["203.0.113.77"],
				responseBody: '{"queued":true}',
			},
		};
		const server = await worker({
			callbacks: [callbackPolicy(SPLIT_RESULT_PATH), other],
		});
		const wrongSource = await callback(
			server,
			SPLIT_RESULT_PATH,
			{},
			other.relay.allowedIps[0],
		);
		expect(wrongSource.status).toBe(403);
		await wrongSource.text();
		const trusted = await callback(
			server,
			other.path,
			{},
			other.relay.allowedIps[0],
		);
		expect(trusted.status).toBe(200);
		expect(await trusted.json()).toEqual({ queued: true });
		expect((await server.request(other.path)).status).toBe(404);
	});

	it("proxies a callback without a queue policy", async () => {
		const workerWithoutPlugin = await worker();
		const offlineWithoutPlugin = await callback(
			workerWithoutPlugin,
			`${SPLIT_RESULT_PATH}?t=tok_absent`,
			{ ok: true },
		);
		expect(offlineWithoutPlugin.status).toBe(503);
		await offlineWithoutPlugin.text();
	});

	it("buffers authorized plugin callbacks while the app is down and refuses untrusted IPs", async () => {
		const relayWorker = await worker({
			callbacks: [callbackPolicy(SPLIT_RESULT_PATH)],
		});

		const refused = await callback(
			relayWorker,
			`${SPLIT_RESULT_PATH}?t=tok_bad_ip`,
			{ ok: false },
			"203.0.113.77",
		);
		expect(refused.status).toBe(403);
		await refused.text();

		const accepted = await callback(
			relayWorker,
			`${SPLIT_RESULT_PATH}?t=tok_queued`,
			{ ok: true, tx: "SPLIT1" },
		);
		expect(accepted.status).toBe(200);
		expect(await accepted.json()).toEqual({
			ResultCode: 0,
			ResultDesc: "Accepted",
		});

		const app = await origin(respond(200, "{}"));
		const { notices } = await connect(relayWorker, app);
		await until(() => app.requests.length === 1);
		await until(() =>
			notices.some((notice) => notice.event === "callback.replayed"),
		);

		expect(app.requests[0]?.method).toBe("POST");
		expect(app.requests[0]?.url).toBe(`${SPLIT_RESULT_PATH}?t=tok_queued`);
		expect(app.requests[0]?.headers["cf-connecting-ip"]).toBe(SAFARICOM_IP);
		expect(bodies(app)).toEqual([{ ok: true, tx: "SPLIT1" }]);
		expect(notices).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					event: "callback.refused",
					path: SPLIT_RESULT_PATH,
					ip: "203.0.113.77",
				}),
				expect.objectContaining({
					event: "callback.queued",
					path: SPLIT_RESULT_PATH,
					kind: "plugin",
				}),
				expect.objectContaining({
					event: "callback.replayed",
					path: SPLIT_RESULT_PATH,
					kind: "plugin",
				}),
			]),
		);
	});
});
