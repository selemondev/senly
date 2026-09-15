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
			rest: { service: "senly", request: { statusCode: 402 } },
		});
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
	it("maps warnings amber, errors red, and everything else neutral", () => {
		expect(levelTone("warn")).toBe("warn");
		expect(levelTone("error")).toBe("destructive");
		expect(levelTone("info")).toBe("secondary");
		expect(levelTone("debug")).toBe("secondary");
	});
});
