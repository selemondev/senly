import type { WideEvent } from "evlog";
import { afterEach, describe, expect, it, vi } from "vitest";

import { shouldKeepLog } from "../src/sampling.js";

const event = (fields: Partial<WideEvent> = {}): WideEvent => ({
	environment: "test",
	level: "info",
	service: "logger-tests",
	timestamp: "2026-08-28T00:00:00.000Z",
	...fields,
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("shouldKeepLog", () => {
	it("keeps events when sampling is not configured", () => {
		expect(shouldKeepLog(event())).toBe(true);
	});

	it("always keeps errors, failed outcomes, and failed HTTP requests", () => {
		const sampling = { rates: { error: 0, info: 0 } };

		expect(shouldKeepLog(event({ level: "error" }), sampling)).toBe(true);
		expect(shouldKeepLog(event({ outcome: "failed" }), sampling)).toBe(true);
		expect(
			shouldKeepLog(event({ request: { statusCode: 503 } }), sampling),
		).toBe(true);
	});

	it("keeps events that match every field in a retention rule", () => {
		const sampledEvent = event({
			domain: "payments",
			outcome: "success",
			provider: { provider: "daraja" },
			request: { durationMs: 0, statusCode: 200 },
		});

		expect(
			shouldKeepLog(sampledEvent, {
				keep: [
					{
						domain: "payments",
						durationMs: 0,
						outcome: "success",
						provider: "daraja",
						statusCode: 200,
					},
				],
				rates: { info: 0 },
			}),
		).toBe(true);
	});

	it("clamps rates and samples against the configured percentage", () => {
		const random = vi.spyOn(Math, "random");
		random.mockReturnValue(0.49);
		expect(shouldKeepLog(event(), { rates: { info: 50 } })).toBe(true);

		random.mockReturnValue(0.5);
		expect(shouldKeepLog(event(), { rates: { info: 50 } })).toBe(false);

		random.mockReturnValue(0);
		expect(shouldKeepLog(event(), { rates: { info: -1 } })).toBe(false);

		random.mockReturnValue(0.999);
		expect(shouldKeepLog(event(), { rates: { info: 101 } })).toBe(true);
	});
});
