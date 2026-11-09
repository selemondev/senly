import { TestClockAdvanceFailedError } from "@senly/errors";
import { TestClockStatus } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { waitForTestClockAdvance } from "@/core/test-clocks/wait";
import type { PaymentContext } from "@/core/types/context";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)(
	"waitForTestClockAdvance (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let queuedClockIds: string[] = [];
		let jobReads = 0;

		const contextFor = () =>
			// SAFETY: the wait and the lost-advance check read only these fields; a full PaymentContext needs Redis.
			({
				options: { version: "2026-08-27" },
				version: "2026-08-27",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: {
					testClock: {
						getJobs: async () => {
							jobReads += 1;
							return queuedClockIds.map((id) => ({
								data: { data: { test_clock_id: id } },
							}));
						},
					},
				},
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				logger: {
					debug: () => {},
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			}) as unknown as PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		const advancingClock = async (idleMs: number) => {
			const clock = await kit.internalAdapter.createTestClock({
				name: "wait",
				frozen_time: new Date("2030-01-01Z"),
			});
			await kit.internalAdapter.transitionTestClock(
				clock.id,
				[TestClockStatus.READY],
				{
					status: TestClockStatus.ADVANCING,
					advance_target: new Date("2030-02-01Z"),
				},
			);
			await kit.pool.query(
				"UPDATE test_clocks SET updated_at = now() - make_interval(secs => $2) WHERE id = $1",
				[stripPrefix(clock.id), idleMs / 1000],
			);
			return clock;
		};

		it("fails a lost advance with TEST_CLOCK_ADVANCE_LOST instead of waiting out the timeout", async () => {
			queuedClockIds = [];
			const clock = await advancingClock(120_000);
			const started = performance.now();

			const error = await waitForTestClockAdvance(
				contextFor(),
				clock.id,
				10_000,
			).then(
				() => null,
				(caught: unknown) => caught,
			);

			expect(performance.now() - started).toBeLessThan(5_000);
			expect(error).toBeInstanceOf(TestClockAdvanceFailedError);
			expect(error).toMatchObject({
				errorCode: "TEST_CLOCK_ADVANCE_FAILED",
				context: {
					test_clock_id: clock.id,
					cause: { code: "TEST_CLOCK_ADVANCE_LOST" },
				},
			});
			expect(
				(await kit.internalAdapter.findTestClockById(clock.id))?.status,
			).toBe(TestClockStatus.FAILED);
		}, 15_000);

		it("keeps waiting while the advance job is still queued, reading the queue at most every 5 s", async () => {
			const clock = await advancingClock(120_000);
			queuedClockIds = [clock.id];
			jobReads = 0;

			const error = await waitForTestClockAdvance(
				contextFor(),
				clock.id,
				1_000,
			).then(
				() => null,
				(caught: unknown) => caught,
			);

			expect(error).toMatchObject({
				errorCode: "TEST_CLOCK_WAIT_TIMEOUT",
				context: { test_clock_id: clock.id, timeout_ms: 1_000 },
			});
			expect(jobReads).toBe(1);
			expect(
				(await kit.internalAdapter.findTestClockById(clock.id))?.status,
			).toBe(TestClockStatus.ADVANCING);
		});

		it("times out with TEST_CLOCK_WAIT_TIMEOUT while a recent advance is still running", async () => {
			queuedClockIds = [];
			const clock = await advancingClock(0);

			const error = await waitForTestClockAdvance(
				contextFor(),
				clock.id,
				300,
			).then(
				() => null,
				(caught: unknown) => caught,
			);

			expect(error).toMatchObject({ errorCode: "TEST_CLOCK_WAIT_TIMEOUT" });
		});

		it("resolves with the clock once it is READY", async () => {
			const clock = await kit.internalAdapter.createTestClock({
				name: "ready",
				frozen_time: new Date("2030-01-01Z"),
			});

			await expect(
				waitForTestClockAdvance(contextFor(), clock.id, 300),
			).resolves.toMatchObject({
				id: clock.id,
				status: TestClockStatus.READY,
			});
		});
	},
);
