import { afterEach, describe, expect, it, vi } from "vitest";

import { createLogger, shouldPublishLog } from "../src/logger.js";

afterEach(() => {
	vi.restoreAllMocks();
});

describe("shouldPublishLog", () => {
	it("publishes messages at or above the configured level", () => {
		expect(shouldPublishLog("info", "debug")).toBe(false);
		expect(shouldPublishLog("info", "info")).toBe(true);
		expect(shouldPublishLog("info", "error")).toBe(true);
	});
});

describe("createLogger", () => {
	it("filters custom log output and maps success to info", () => {
		const writes: unknown[][] = [];
		const logger = createLogger({
			level: "info",
			log: (...params) => writes.push(params),
		});

		logger.debug("hidden");
		logger.info("ready", { port: 3000 });
		logger.success("started");
		logger.error("failed", new Error("boom"));

		expect(writes).toHaveLength(3);
		expect(writes[0]).toEqual(["info", "ready", { port: 3000 }]);
		expect(writes[1]).toEqual(["info", "started"]);
		expect(writes[2]?.slice(0, 2)).toEqual(["error", "failed"]);
		expect(logger.level).toBe("info");
	});

	it("suppresses every message when disabled", () => {
		const log = vi.fn();
		const logger = createLogger({ disabled: true, level: "debug", log });

		logger.error("failed");

		expect(log).not.toHaveBeenCalled();
	});

	it("formats uncolored console output with timestamp and app name", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const logger = createLogger({
			appName: "Worker",
			disableColors: true,
			level: "warn",
		});

		logger.warn("slow", { durationMs: 25 });

		expect(warn).toHaveBeenCalledWith(
			expect.stringMatching(
				/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z WARN \[Worker\]: slow$/,
			),
			{ durationMs: 25 },
		);
	});
});
