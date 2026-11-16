import { describe, expect, it } from "vitest";

import {
	initialLogsSearch,
	levelTone,
	logRowFrom,
	logsSearchSchema,
} from "../src/routes/logs/view";

describe("logsSearchSchema", () => {
	it("keeps the filters and pause flag a shared link carries", () => {
		expect(
			logsSearchSchema.parse({
				level: "warn",
				domain: "payment",
				outcome: "failed",
				live: "false",
			}),
		).toEqual({
			level: "warn",
			domain: "payment",
			outcome: "failed",
			live: false,
		});
	});

	it("runs the tail by default and drops absent facets", () => {
		expect(logsSearchSchema.parse({})).toEqual(initialLogsSearch);
		expect(initialLogsSearch).toEqual({ live: true });
	});

	it("heals a hand-edited url instead of throwing the reader at an error", () => {
		expect(
			logsSearchSchema.parse({
				level: "loud",
				domain: "   ",
				live: "maybe",
			}),
		).toEqual({ live: true });
	});
});

describe("logRowFrom", () => {
	it("reads the summary columns and keeps the rest whole", () => {
		const row = logRowFrom({
			timestamp: "2026-01-01T00:00:00.000Z",
			level: "warn",
			domain: "payment",
			action: "charge",
			outcome: "failed",
			message: "card declined",
			service: "senly",
			request: { statusCode: 402 },
		});
		expect(row).toEqual({
			time: "2026-01-01T00:00:00.000Z",
			level: "warn",
			domain: "payment",
			action: "charge",
			outcome: "failed",
			message: "card declined",
			source: "payment",
			method: null,
			route: null,
			statusCode: 402,
			durationMs: null,
			requestId: null,
			rest: { service: "senly", request: { statusCode: 402 } },
		});
	});

	it("reads the request columns of an API line and labels provider and job sources", () => {
		const api = logRowFrom({
			domain: "invoice",
			request: {
				method: "POST",
				route: "/invoices/:id/finalize",
				statusCode: 200,
				durationMs: 42,
				requestId: "req_1",
			},
		});
		expect(api).toMatchObject({
			source: "API",
			method: "POST",
			route: "/invoices/:id/finalize",
			statusCode: 200,
			durationMs: 42,
			requestId: "req_1",
		});
		expect(logRowFrom({ domain: "provider" }).source).toBe("Provider");
		expect(logRowFrom({ domain: "queue" }).source).toBe("Job");
	});

	it("reads defensively when a frame is missing or mis-typed fields", () => {
		const row = logRowFrom({ level: 7, detail: { code: 1 } });
		expect(row.level).toBe("info");
		expect(row.time).toBeNull();
		expect(row.domain).toBeNull();
		expect(row.message).toBeNull();
		expect(row.rest).toEqual({ detail: { code: 1 } });
	});
});

describe("levelTone", () => {
	it("maps errors red, warnings amber, info blue and debug grey", () => {
		expect(levelTone("fatal")).toBe("negative");
		expect(levelTone("error")).toBe("negative");
		expect(levelTone("warn")).toBe("warning");
		expect(levelTone("info")).toBe("info");
		expect(levelTone("debug")).toBe("neutral");
		expect(levelTone("trace")).toBe("neutral");
	});
});
