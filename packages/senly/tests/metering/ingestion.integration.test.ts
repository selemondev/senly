import {
	CounterStrategy,
	Ingestion,
	type IngestionError,
	type MeterEventSink,
	memoryStore,
} from "@senly/ingestion";
import { UsageAggregation } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

import { createMeteringKit, DAY_MS, type MeteringSeeds } from "./kit";

const unavailable = testClockUnavailable();

describe.skipIf(unavailable !== null)(
	"@senly/ingestion counter readings into a real Senly (PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;
		let seeds: MeteringSeeds;

		beforeAll(async () => {
			app = await createTestClockApp();
			seeds = createMeteringKit(app.database);
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		test("records register growth as meter events, refuses stale readings, and replays unsent usage once", async () => {
			const meter = await seeds.seedMeter(UsageAggregation.SUM, "wh");
			const customer = await seeds.seedCustomer();
			const store = memoryStore();
			const errors: IngestionError[] = [];
			const now = Date.now();
			const unavailable = {
				meterEvents: {
					batch: async () => {
						throw Object.assign(new Error("Senly is restarting"), {
							statusCode: 503,
						});
					},
				},
			};
			const run = async (
				billing: MeterEventSink,
				readings: Array<[number, number]>,
			) => {
				const ingestion = Ingestion({
					billing,
					store,
					onError: (error) => errors.push(error),
				});
				const meterClient = ingestion
					.strategy(
						new CounterStrategy({ property: "wh", scale: 1000, interval: 0 }),
					)
					.ingest(meter.event_name)
					.client({
						externalCustomerId: customer.external_id!,
						device: "inverter-7",
					});
				for (const [kwh, at] of readings) await meterClient.record(kwh, { at });
				await ingestion.close();
			};

			await run(app.senly, [
				[100, now - 40 * DAY_MS],
				[101.5, now - 39 * DAY_MS],
			]);
			await run(unavailable, [
				[101.5, now - 39 * DAY_MS],
				[102.25, now - 3 * 60_000],
			]);
			await run(app.senly, [
				[102.25, now - 3 * 60_000],
				[103, now - 60_000],
			]);

			const list = await app.senly.meterEvents.list({
				external_customer_id: customer.external_id!,
				event_name: meter.event_name,
				limit: 100,
			});
			expect(list.data.map((event) => event.properties.wh).sort()).toEqual([
				750, 750,
			]);
			expect(errors.map((error) => error.code)).toEqual([
				"EVENT_REJECTED",
				"SEND_FAILED",
			]);
			expect(errors[0]?.events[0]?.properties.wh).toBe(1500);
			expect(list.data.map((event) => event.idempotency_key)).toContain(
				errors[1]?.events[0]?.idempotency_key,
			);
		}, 60_000);
	},
);
