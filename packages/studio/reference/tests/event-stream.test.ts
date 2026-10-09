import { describe, expect, it } from "vitest";

import { EventStreamFeed, parseEventStream } from "../src/lib/event-stream.ts";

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
