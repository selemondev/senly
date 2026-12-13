import type {
	LogDrainRecord,
	LogFieldInput,
	LoggerOptions,
} from "@senly/logger";
import type { WideEvent } from "evlog";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { initSenly } from "@/core/init/base";
import type { SenlyOptions } from "@/core/types/init";
import { partialFake } from "@/test-support/partial-fake";

const neverInit = () => new Promise<never>(() => {});

const startWithLogger = (logger: LoggerOptions) =>
	initSenly(
		partialFake<SenlyOptions>({
			version: "2026-11-26",
			database: {},
			redis: {},
			baseURL: "http://localhost:3000",
			logger,
		}),
		neverInit,
	);

const drained = () => {
	const records: LogDrainRecord[] = [];
	const drain = (batch: LogDrainRecord[]) => {
		records.push(...batch);
	};
	const requestLogsOf = (event: WideEvent): Array<{ message?: string }> =>
		Array.isArray(event.requestLogs) ? event.requestLogs : [];
	const hasErrorMessage = (event: WideEvent, message: string): boolean => {
		const error = event.error;
		return (
			error instanceof Object && "message" in error && error.message === message
		);
	};
	const find = (message: string) =>
		records
			.map((record) => record.event)
			.find(
				(event) =>
					requestLogsOf(event).some((log) => log.message === message) ||
					hasErrorMessage(event, message),
			);
	return { drain, find };
};

describe("billing.logger", () => {
	beforeEach(() => {
		vi.stubEnv(
			"SENLY_SECRET",
			"whsec_MfKQ9r8GKYqrTwjUPD8ILPZIjRSB9AYP6x6BH4KW8n0",
		);
		vi.stubEnv("DARAJA_CONSUMER_KEY", "key");
		vi.stubEnv("DARAJA_CONSUMER_SECRET", "secret");
		vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "174379");
		vi.stubEnv("DARAJA_PASS_KEY", "pass");
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		vi.useRealTimers();
	});

	test("records logged right after createSenly reach the app's drain, redacted", async () => {
		const { drain, find } = drained();
		const billing = startWithLogger({ drain });

		billing.logger.info("order shipped", {
			order: { id: "ord_1", token: "tok_live_123" },
		});
		await billing.logger.flush();

		const event = find("order shipped");
		expect(event).toMatchObject({ order: { id: "ord_1" } });
		expect(JSON.stringify(event)).not.toContain("tok_live_123");
	});

	test("a record logged before logging is configured keeps the fields it was logged with", async () => {
		const { drain, find } = drained();
		const billing = startWithLogger({ drain });
		const fields: LogFieldInput = { stage: "packed" };

		billing.logger.info("order moved", fields);
		fields.stage = "delivered";
		await billing.logger.flush();

		expect(find("order moved")).toMatchObject({ stage: "packed" });
	});

	test("a record logged before logging is configured keeps the time it was logged", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-10-29T08:00:00.000Z"));
		const { drain, find } = drained();
		const billing = startWithLogger({ drain });

		billing.logger.info("order packed");
		vi.setSystemTime(new Date("2026-10-29T09:00:00.000Z"));
		await billing.logger.flush();

		expect(find("order packed")?.timestamp).toBe("2026-10-29T08:00:00.000Z");
	});

	test("errors keep their order with fields set before them", async () => {
		const { drain, find } = drained();
		const billing = startWithLogger({ drain });

		billing.logger.set({ tenant: "acme" });
		billing.logger.error(new Error("label printer offline"));
		await billing.logger.flush();

		expect(find("label printer offline")).toMatchObject({
			level: "error",
			tenant: "acme",
		});
	});

	test("enrichers from the logger options run on app records", async () => {
		const { drain, find } = drained();
		const billing = startWithLogger({
			drain,
			enrichers: [(event) => ({ ...event, region: "eu-west" })],
		});

		billing.logger.warn("stock low");
		await billing.logger.flush();

		expect(find("stock low")).toMatchObject({ region: "eu-west" });
	});

	test("every drain in drains receives redacted, sampled records", async () => {
		const first: WideEvent[] = [];
		const second: WideEvent[] = [];
		const billing = startWithLogger({
			drains: [
				(event) => {
					first.push(event);
				},
				(event) => {
					second.push(event);
				},
			],
			sampling: { rates: { info: 0 } },
		});

		billing.logger.info("cart viewed");
		billing.logger.warn("refund requested", { token: "tok_live_456" });
		await billing.logger.flush();

		for (const events of [first, second]) {
			expect(events).toHaveLength(1);
			expect(events[0]).toMatchObject({ level: "warn" });
			expect(JSON.stringify(events[0])).not.toContain("tok_live_456");
		}
	});

	test("pipeline batch size decides when the drain receives a batch", async () => {
		const batches: LogDrainRecord[][] = [];
		const billing = startWithLogger({
			drain: (batch) => {
				batches.push(batch);
			},
			pipeline: { batch: { size: 2, intervalMs: 60_000 } },
		});

		billing.logger.info("first");
		billing.logger.info("second");

		await vi.waitFor(() => expect(batches).toHaveLength(1), { timeout: 1_000 });
		expect(batches[0]).toHaveLength(2);
	});
});
