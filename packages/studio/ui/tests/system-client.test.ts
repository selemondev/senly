import { describe, expect, it } from "vitest";

import {
	appendCapped,
	createSseParser,
	nextBackoffMs,
} from "../src/lib/system-client";

describe("createSseParser", () => {
	it("dispatches one frame per blank line, data parsed as json", () => {
		const frames = createSseParser().write(
			'id: a\nevent: log\ndata: {"x":1}\n\n',
		);

		expect(frames).toEqual([{ id: "a", event: "log", data: { x: 1 } }]);
	});

	it("reassembles a frame split across three chunks", () => {
		const parser = createSseParser();

		expect(parser.write("id: b")).toEqual([]);
		expect(parser.write("\nevent: event\ndata: [1,")).toEqual([]);
		expect(parser.write("2]\n\n")).toEqual([
			{ id: "b", event: "event", data: [1, 2] },
		]);
	});

	it("ignores keepalive comments", () => {
		expect(createSseParser().write(": keepalive 99\n\n")).toEqual([]);
	});

	it("leaves id null when the frame carries no id line", () => {
		const frames = createSseParser().write("event: log\ndata: {}\n\n");

		expect(frames).toEqual([{ id: null, event: "log", data: {} }]);
	});

	it("parses crlf line endings", () => {
		const frames = createSseParser().write(
			'id: a\r\nevent: log\r\ndata: {"x":1}\r\n\r\n',
		);

		expect(frames).toEqual([{ id: "a", event: "log", data: { x: 1 } }]);
	});

	it("joins multi-line data with newlines and keeps unparseable text raw", () => {
		// The lane serializes one `data:` line per frame, so anything else is
		// a foreign producer: the assembled text is still the honest payload.
		const frames = createSseParser().write("data: a\ndata: b\n\n");

		expect(frames).toEqual([{ id: null, event: "message", data: "a\nb" }]);
	});
});

describe("nextBackoffMs", () => {
	it("doubles from 250ms and caps at five seconds", () => {
		expect(nextBackoffMs(0)).toBe(250);
		expect(nextBackoffMs(3)).toBe(2000);
		expect(nextBackoffMs(9)).toBe(5000);
	});
});

describe("appendCapped", () => {
	it("drops from the front past the cap and never mutates the input", () => {
		const rows = [1, 2];

		const capped = appendCapped(rows, 3, 2);

		expect(capped).toEqual([2, 3]);
		expect(rows).toEqual([1, 2]);
	});
});
