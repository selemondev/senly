import { afterEach, describe, expect, it } from "vitest";

import {
	EventStreamFeed,
	parseEventStream,
	playgroundFetchOptions,
	playgroundProxyUrl,
	setPlaygroundAuthorization,
	setPlaygroundConnector,
} from "../src/lib/event-stream.ts";

describe("parseEventStream", () => {
	it("keeps an unterminated frame for the next chunk and skips keepalive comments", () => {
		const first = parseEventStream(
			'id: 1\nevent: connected\ndata: {"at":"now"}\n\n: keepalive 1\n\nid: 2\nevent: log\ndata: {"le',
		);
		expect(first.frames).toEqual([
			{ id: "1", event: "connected", data: '{"at":"now"}' },
		]);

		const second = parseEventStream(`${first.rest}vel":"info"}\n\n`);
		expect(second).toEqual({
			frames: [{ id: "2", event: "log", data: '{"level":"info"}' }],
			rest: "",
		});
	});

	it("joins multi-line data and handles a CRLF split across chunks", () => {
		const first = parseEventStream("data: one\r\ndata: two\r\n\r");
		expect(first.frames).toEqual([]);
		expect(parseEventStream(`${first.rest}\n`).frames).toEqual([
			{ id: null, event: "message", data: "one\ntwo" },
		]);
	});
});

describe("EventStreamFeed", () => {
	it("publishes frames while the stream stays open and cancels it on stop", async () => {
		const encoder = new TextEncoder();
		const cancelled = Promise.withResolvers<void>();
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(encoder.encode("event: connected\ndata: {}\n\n"));
				controller.enqueue(encoder.encode("data: a"));
			},
			cancel() {
				cancelled.resolve();
			},
		});
		const feed = new EventStreamFeed(body);
		const firstFrame = Promise.withResolvers<void>();
		const unsubscribe = feed.subscribe(firstFrame.resolve);
		await firstFrame.promise;

		expect(feed.getSnapshot()).toMatchObject({
			status: "streaming",
			received: 1,
			frames: [{ id: null, event: "connected", data: "{}" }],
		});

		feed.stop();
		await cancelled.promise;
		expect(feed.getSnapshot().status).toBe("stopped");
		unsubscribe();
	});
});

describe("playground connector proxy", () => {
	const pairing = {
		token: "A".repeat(43),
		port: 4983,
	};

	afterEach(() => {
		setPlaygroundConnector(null);
		setPlaygroundAuthorization(null);
	});

	it("rewrites playground URLs to the local studio connector proxy", () => {
		expect(
			playgroundProxyUrl(
				"http://127.0.0.1:4020/api/billing/customers?limit=10",
				pairing,
				false,
			),
		).toBe(
			"http://127.0.0.1:4983/api/studio/reference/proxy?url=http%3A%2F%2F127.0.0.1%3A4020%2Fapi%2Fbilling%2Fcustomers%3Flimit%3D10",
		);
		expect(
			playgroundProxyUrl(
				new URL("http://127.0.0.1:4020/api/billing/customers"),
				pairing,
				true,
			),
		).toBe(
			"/api/studio/reference/proxy?url=http%3A%2F%2F127.0.0.1%3A4020%2Fapi%2Fbilling%2Fcustomers",
		);
		expect(
			playgroundProxyUrl("http://127.0.0.1:4020/api/billing/customers", null),
		).toBe("http://127.0.0.1:4020/api/billing/customers");
	});

	it("attaches x-studio-token and playground authorization without overwriting manual headers", () => {
		setPlaygroundConnector(pairing);
		setPlaygroundAuthorization("Bearer sp1.9999999999.sig");

		const injected = playgroundFetchOptions.onRequestInit({ method: "GET" });
		const injectedHeaders = new Headers(injected.headers);
		expect(injectedHeaders.get("x-studio-token")).toBe(pairing.token);
		expect(injectedHeaders.get("authorization")).toBe(
			"Bearer sp1.9999999999.sig",
		);

		const manual = playgroundFetchOptions.onRequestInit({
			method: "GET",
			headers: { authorization: "Bearer custom-token" },
		});
		const manualHeaders = new Headers(manual.headers);
		expect(manualHeaders.get("authorization")).toBe("Bearer custom-token");
		expect(manualHeaders.get("x-studio-token")).toBe(pairing.token);
	});
});

it("keeps the production playground on the Studio Worker", () => {
	expect(
		playgroundProxyUrl(
			"https://app.shop.test/api/billing/customers",
			{ token: "cloudflare-access", port: null },
			false,
		),
	).toBe(
		"/api/studio/reference/proxy?url=https%3A%2F%2Fapp.shop.test%2Fapi%2Fbilling%2Fcustomers",
	);
});
