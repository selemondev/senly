import type { WideEvent } from "evlog";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
	createAppLogger,
	createLogContext,
	flushRuntimeLogs,
	getDrainDropTotalForTests,
	initRuntimeLogger,
} from "../src/logger.js";
import {
	createLogStream,
	getRecentLogs,
	setDefaultLogStream,
} from "../src/stream.js";

const collectedEvents = () => {
	const events: WideEvent[] = [];
	return {
		drain: (records: Array<{ event: WideEvent }>) => {
			events.push(...records.map((record) => record.event));
		},
		events,
	};
};

afterEach(async () => {
	await flushRuntimeLogs();
	vi.restoreAllMocks();
});

describe("runtime logger", { concurrent: false }, () => {
	it("emits redacted records to the internal stream and external drain", async () => {
		const collected = collectedEvents();
		await initRuntimeLogger("logger-tests", {
			drain: collected.drain,
			pipeline: false,
			silent: true,
			stream: { buffer: 10 },
		});
		expect(
			createLogContext({ Authorization: "Bearer short" }).getContext(),
		).toMatchObject({ Authorization: "[redacted]" });
		const logger = createAppLogger({
			Authorization: "Bearer short",
			actor: { userId: "user_1" },
		});

		logger.info("ready Bearer short");
		await logger.flush();

		expect(collected.events).toHaveLength(1);
		expect(collected.events[0]).toMatchObject({
			Authorization: "[redacted]",
			actor: { userId: "user_1" },
			domain: "app",
			level: "info",
			service: "logger-tests",
			requestLogs: [{ level: "info", message: "ready Bearer ***" }],
		});
		expect(getRecentLogs()).toEqual(collected.events);
	});

	it("samples external drains without removing internal stream events", async () => {
		const collected = collectedEvents();
		await initRuntimeLogger("logger-tests", {
			drain: collected.drain,
			pipeline: false,
			sampling: { rates: { info: 0 } },
			silent: true,
			stream: { buffer: 10 },
		});
		const logger = createAppLogger();

		logger.info("sampled-out");
		logger.error(new Error("always-kept"));
		await logger.flush();

		expect(collected.events).toHaveLength(1);
		expect(collected.events[0]?.level).toBe("error");
		expect(getRecentLogs()).toHaveLength(2);
	});

	it("can disable the internal stream without disabling external drains", async () => {
		const collected = collectedEvents();
		await initRuntimeLogger("logger-tests", {
			drain: collected.drain,
			pipeline: false,
			silent: true,
			stream: false,
		});

		createAppLogger().info("external-only");
		await flushRuntimeLogs();

		expect(collected.events).toHaveLength(1);
		expect(getRecentLogs()).toHaveLength(0);
	});

	it("redacts fields added by asynchronous enrichers", async () => {
		const collected = collectedEvents();
		await initRuntimeLogger("logger-tests", {
			drain: collected.drain,
			enrichers: [
				async (event) => ({
					...event,
					"api-key": "enricher-secret",
				}),
			],
			pipeline: false,
			silent: true,
		});

		createAppLogger().warn("enriched");
		await flushRuntimeLogs();

		expect(collected.events[0]?.["api-key"]).toBe("[redacted]");
	});

	it("flushes batched drains on demand", async () => {
		const batches: WideEvent[][] = [];
		await initRuntimeLogger("logger-tests", {
			drain: (records) => {
				batches.push(records.map((record) => record.event));
			},
			silent: true,
		});

		createAppLogger().info("buffered");
		expect(batches).toHaveLength(0);
		await flushRuntimeLogs();

		expect(batches).toHaveLength(1);
		expect(batches[0]).toHaveLength(1);
	});

	it("waits for unbatched asynchronous drains during flush", async () => {
		const delivered: WideEvent[] = [];
		let release: (() => void) | undefined;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		await initRuntimeLogger("logger-tests", {
			drain: async (records) => {
				await gate;
				delivered.push(...records.map((record) => record.event));
			},
			pipeline: false,
			silent: true,
		});

		createAppLogger().info("awaited");
		const flushing = flushRuntimeLogs();
		await Promise.resolve();
		expect(delivered).toHaveLength(0);

		release?.();
		await flushing;
		expect(delivered).toHaveLength(1);
	});

	it("flushes the previous pipeline before logger reconfiguration", async () => {
		const first = collectedEvents();
		const second = collectedEvents();
		await initRuntimeLogger("first", {
			drain: first.drain,
			silent: true,
		});
		createAppLogger().info("before reconfigure");

		await initRuntimeLogger("second", {
			drain: second.drain,
			pipeline: false,
			silent: true,
		});

		expect(first.events).toHaveLength(1);
		createAppLogger().info("after reconfigure");
		await flushRuntimeLogs();
		expect(second.events).toHaveLength(1);
	});

	it("uses throwing raw drains so retries and drop accounting observe failures", async () => {
		const publicDrain = vi.fn(async () => {});
		const raw = vi.fn(async () => {
			throw new Error("delivery failed");
		});
		Object.assign(publicDrain, { raw });
		const errors: Array<Error | undefined> = [];
		await initRuntimeLogger("logger-tests", {
			drain: publicDrain,
			onDrainError: (error) => errors.push(error),
			pipeline: {
				batch: { size: 1 },
				retry: { initialDelayMs: 0, maxAttempts: 2, maxDelayMs: 0 },
			},
			silent: true,
			stream: false,
		});

		createAppLogger().info("raw failure");
		await flushRuntimeLogs();

		expect(publicDrain).not.toHaveBeenCalled();
		expect(raw).toHaveBeenCalledTimes(2);
		expect(errors[0]?.message).toBe("delivery failed");
		expect(getDrainDropTotalForTests()).toBe(1);
	});

	it("retries event-at-a-time drains without replaying successful records", async () => {
		const attempts = new Map<string, number>();
		const delivered: string[] = [];
		await initRuntimeLogger("logger-tests", {
			drains: [
				async (event) => {
					const action = String(event.action);
					const attempt = (attempts.get(action) ?? 0) + 1;
					attempts.set(action, attempt);
					if (action === "second" && attempt === 1) {
						throw new Error("retry second");
					}
					delivered.push(action);
				},
			],
			pipeline: {
				batch: { size: 20 },
				retry: { initialDelayMs: 0, maxAttempts: 2, maxDelayMs: 0 },
			},
			silent: true,
		});

		createAppLogger({ action: "first" }).info("first");
		createAppLogger({ action: "second" }).info("second");
		await flushRuntimeLogs();

		expect(attempts).toEqual(
			new Map([
				["first", 1],
				["second", 2],
			]),
		);
		expect(delivered).toEqual(["first", "second"]);
	});

	it("isolates stream mutations from external drains", async () => {
		const collected = collectedEvents();
		await initRuntimeLogger("logger-tests", {
			drain: collected.drain,
			pipeline: false,
			silent: true,
		});
		const stream = createLogStream({
			buffer: 10,
			filter: (event) => {
				event.level = "error";
				event.Authorization = "stream-secret";
				return true;
			},
		});
		setDefaultLogStream(stream);

		createAppLogger().info("immutable external event");
		await flushRuntimeLogs();

		expect(collected.events[0]?.level).toBe("info");
		expect(collected.events[0]?.Authorization).toBeUndefined();
		expect(stream.recent()[0]).toMatchObject({
			Authorization: "stream-secret",
			level: "error",
		});
	});

	it("continues external delivery when an optional stream filter throws", async () => {
		const collected = collectedEvents();
		await initRuntimeLogger("logger-tests", {
			drain: collected.drain,
			pipeline: false,
			silent: true,
		});
		setDefaultLogStream(
			createLogStream({
				filter: () => {
					throw new Error("stream filter failed");
				},
			}),
		);

		createAppLogger().info("still delivered");
		await flushRuntimeLogs();

		expect(collected.events).toHaveLength(1);
	});

	it("removes prior terminal fields when a context logger rolls over", async () => {
		const collected = collectedEvents();
		await initRuntimeLogger("logger-tests", {
			drain: collected.drain,
			pipeline: false,
			silent: true,
		});
		const logger = createLogContext({ domain: "rollover" });

		logger.error(new Error("first"));
		logger.info("recovered");
		await flushRuntimeLogs();

		expect(collected.events).toHaveLength(2);
		expect(collected.events[0]).toMatchObject({ level: "error" });
		expect(collected.events[1]).toMatchObject({
			level: "info",
			requestLogs: [{ level: "info", message: "recovered" }],
		});
		expect(collected.events[1]?.error).toBeUndefined();
	});

	it("reports drain failures without leaking their sensitive message", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const errors: Array<Error | undefined> = [];
		await initRuntimeLogger("logger-tests", {
			drain: () => {
				throw new Error("Bearer short");
			},
			onDrainError: (error) => errors.push(error),
			pipeline: false,
			silent: true,
			stream: { buffer: 10 },
		});

		createLogContext().info("trigger failure");
		await flushRuntimeLogs();

		expect(errors[0]?.message).toBe("Bearer short");
		expect(getDrainDropTotalForTests()).toBe(1);
		const degraded = getRecentLogs((event) => event.outcome === "degraded")[0];
		expect(degraded?.drain).toMatchObject({ lastError: "Bearer ***" });
		expect(warn.mock.calls.flat().join(" ")).not.toContain("Bearer short");
	});
});
