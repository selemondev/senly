import type { WideEvent } from "evlog";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createConsoleDrain, createDrain } from "../src/drains.js";

interface TestEventFields {
	action?: string;
	amount?: bigint;
}

const event = (
	level: WideEvent["level"],
	fields: TestEventFields = {},
): WideEvent => ({
	environment: "test",
	level,
	service: "logger-tests",
	timestamp: "2026-08-28T00:00:00.000Z",
	...fields,
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("createConsoleDrain", () => {
	it("routes structured events to the matching console method", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const drain = createConsoleDrain();

		await drain([
			{ event: event("info", { action: "info" }) },
			{ event: event("warn", { action: "warn" }) },
			{ event: event("error", { action: "error" }) },
		]);

		expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
			action: "info",
			level: "info",
		});
		expect(JSON.parse(String(warn.mock.calls[0]?.[0]))).toMatchObject({
			action: "warn",
			level: "warn",
		});
		expect(JSON.parse(String(error.mock.calls[0]?.[0]))).toMatchObject({
			action: "error",
			level: "error",
		});
	});

	it("serializes bigint values and falls back for circular events", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const drain = createConsoleDrain();
		const bigintEvent = event("info", { amount: 10n });
		const circularEvent = event("info");
		circularEvent.self = circularEvent;

		await drain([{ event: bigintEvent }, { event: circularEvent }]);

		expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
			amount: "10",
		});
		expect(JSON.parse(String(log.mock.calls[1]?.[0]))).toMatchObject({
			message: "[unserializable log event]",
		});
	});
});

describe("createDrain", () => {
	it("returns the declared drain unchanged", () => {
		const drain = createConsoleDrain();

		expect(createDrain(drain)).toBe(drain);
	});
});
