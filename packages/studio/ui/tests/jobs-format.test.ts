import { describe, expect, it } from "vitest";

import {
	failedReasonSummary,
	formatDurationMs,
	queueLabel,
} from "../src/routes/jobs/format";
import { jobRunsSearchSchema } from "../src/routes/jobs/search";

describe("queueLabel", () => {
	it("names a core queue by its Senly key", () => {
		expect(queueLabel("senly-payment-process", "payment")).toBe("Payment");
		expect(queueLabel("senly-test-clock-advance", "testClock")).toBe(
			"Test clock",
		);
	});

	it("names a plugin queue after its namespace", () => {
		expect(queueLabel("senly-plugin-discord", "plugin:discord")).toBe(
			"Discord plugin",
		);
		expect(queueLabel("senly-plugin-discord")).toBe("Discord plugin");
	});

	it("reads the key from a core BullMQ name and keeps an unknown name whole", () => {
		expect(queueLabel("senly-payment-process")).toBe("Payment");
		expect(queueLabel("senly-email-delivery")).toBe("Email");
		expect(queueLabel("reports")).toBe("reports");
	});
});

describe("formatDurationMs", () => {
	it("grows the unit with the value", () => {
		expect(formatDurationMs(null)).toBe("—");
		expect(formatDurationMs(850)).toBe("850 ms");
		expect(formatDurationMs(4_210)).toBe("4.2 s");
		expect(formatDurationMs(192_000)).toBe("3 m 12 s");
		expect(formatDurationMs(120_000)).toBe("2 m");
		expect(formatDurationMs(3_840_000)).toBe("1 h 4 m");
	});
});

describe("failedReasonSummary", () => {
	it("reads an HTML error page as its prefix and title", () => {
		expect(
			failedReasonSummary(
				"HTTP 502: <html><head><title>502 Bad Gateway</title></head><body><center><h1>502 Bad Gateway</h1></center><hr><center>nginx</center></body></html>",
			),
		).toBe("HTTP 502: 502 Bad Gateway");
	});

	it("falls back to the page's first text without a title", () => {
		expect(
			failedReasonSummary(
				"HTTP 500: <!DOCTYPE html><body><style>p{color:red}</style><h1>Server &amp; proxy error</h1></body>",
			),
		).toBe("HTTP 500: Server & proxy error");
	});

	it("keeps the first non-blank line of a plain message", () => {
		expect(
			failedReasonSummary("\n  Connection   terminated\n    at Socket.end"),
		).toBe("Connection terminated");
		expect(failedReasonSummary("Expected Array<string>, got number")).toBe(
			"Expected Array<string>, got number",
		);
	});
});

describe("jobRunsSearchSchema", () => {
	it("drops fields a hand-edited URL broke instead of throwing", () => {
		expect(
			jobRunsSearchSchema.parse({
				queue: "senly-payment-process",
				state: "exploded",
				q: "  ",
				from: "not a date",
				to: "2026-10-13T12:00:00.000Z",
			}),
		).toEqual({
			queue: "senly-payment-process",
			to: "2026-10-13T12:00:00.000Z",
		});
	});
});
