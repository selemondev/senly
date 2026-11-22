import { describe, expect, it } from "vitest";

import { createSseParser } from "../../src/core/sse";

describe("createSseParser", () => {
	it("parses a complete frame with id, event and data", () => {
		const parser = createSseParser();
		expect(
			parser.push(
				'id: evt_1\nevent: payment.succeeded\ndata: {"id":"evt_1"}\n\n',
			),
		).toEqual([
			{ id: "evt_1", event: "payment.succeeded", data: '{"id":"evt_1"}' },
		]);
	});

	it("buffers a frame split across chunks, including a CRLF split", () => {
		const parser = createSseParser();
		expect(parser.push("event: payment.fa")).toEqual([]);
		expect(parser.push("iled\r")).toEqual([]);
		expect(parser.push("\ndata: {}\r")).toEqual([]);
		expect(parser.push("\n\r\n")).toEqual([
			{ event: "payment.failed", data: "{}" },
		]);
	});

	it("joins multi-line data, skips comments and defaults the event to message", () => {
		const parser = createSseParser();
		expect(
			parser.push(": keepalive 123\n\ndata: a\ndata:b\n\nevent: x\n\n"),
		).toEqual([{ event: "message", data: "a\nb" }]);
	});

	it("returns every frame in a chunk in order and ignores a leading BOM", () => {
		const parser = createSseParser();
		expect(
			parser.push(
				"\uFEFFevent: one\ndata: 1\n\nevent: two\ndata: 2\n\nevent: thr",
			),
		).toEqual([
			{ event: "one", data: "1" },
			{ event: "two", data: "2" },
		]);
		expect(parser.push("ee\ndata: 3\n\n")).toEqual([
			{ event: "three", data: "3" },
		]);
	});

	it("moves the last event id at the end of each frame, including a frame without data", () => {
		const parser = createSseParser();
		parser.push("id: start\n\n");
		expect(parser.lastEventId).toBe("start");
		parser.push("id: evt_1\nevent: payment.failed\n");
		expect(parser.lastEventId).toBe("start");
		parser.push("data: {}\n\n");
		expect(parser.lastEventId).toBe("evt_1");
	});
});
