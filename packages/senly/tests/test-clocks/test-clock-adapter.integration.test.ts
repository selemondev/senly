import { TestClockStatus } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)("test clock adapter (real PostgreSQL)", () => {
	let kit: TestDatabase;

	beforeAll(async () => {
		kit = await createTestDatabase();
	}, 120_000);

	afterAll(async () => {
		await kit?.teardown();
	});

	it("moves READY → ADVANCING once when two callers race", async () => {
		const clock = await kit.internalAdapter.createTestClock({
			name: "race",
			frozen_time: new Date("2030-01-01Z"),
		});
		const results = await Promise.all(
			[0, 1].map(() =>
				kit.internalAdapter.transitionTestClock(
					clock.id,
					[TestClockStatus.READY, TestClockStatus.FAILED],
					{
						status: TestClockStatus.ADVANCING,
						advance_target: new Date("2030-02-01Z"),
					},
				),
			),
		);
		expect(results.filter(Boolean)).toHaveLength(1);
		expect(results.find(Boolean)).toMatchObject({
			status: "ADVANCING",
			advance_target: new Date("2030-02-01Z").getTime() / 1000,
		});
	});

	it("hands each queued outcome to exactly one caller, in order", async () => {
		const clock = await kit.internalAdapter.createTestClock({
			name: "q",
			frozen_time: new Date("2030-01-01Z"),
		});
		await kit.internalAdapter.pushTestClockOutcomes(clock.id, [
			{ kind: "payment", network: "mpesa", outcome: "insufficient_funds" },
			{ kind: "payment", network: "mpesa", outcome: "success" },
		]);
		const taken = await Promise.all(
			[0, 1, 2].map(() =>
				kit.internalAdapter.takeTestClockOutcome(clock.id, "payment", "mpesa"),
			),
		);
		expect(taken.filter(Boolean).sort()).toEqual([
			"insufficient_funds",
			"success",
		]);
		expect(taken.filter((x) => x === null)).toHaveLength(1);
	});

	it("takes the first outcome of the requested kind and network and leaves the others queued", async () => {
		const clock = await kit.internalAdapter.createTestClock({
			name: "kinds",
			frozen_time: new Date("2030-01-01Z"),
		});
		await kit.internalAdapter.pushTestClockOutcomes(clock.id, [
			{ kind: "refund", network: "mpesa", outcome: "cancelled" },
			{ kind: "payment", network: "mpesa", outcome: "wrong_pin" },
		]);
		expect(
			await kit.internalAdapter.takeTestClockOutcome(
				clock.id,
				"payment",
				"mpesa",
			),
		).toBe("wrong_pin");
		expect(
			(await kit.internalAdapter.findTestClockById(clock.id))?.outcome_queue,
		).toEqual([{ kind: "refund", network: "mpesa", outcome: "cancelled" }]);
	});

	it("keeps every simulated result when pushes record concurrently", async () => {
		const clock = await kit.internalAdapter.createTestClock({
			name: "results",
			frozen_time: new Date("2030-01-01Z"),
		});
		const ids = Array.from({ length: 10 }, (_, i) => `ws_CO_${i}`);
		await Promise.all(
			ids.map((id) =>
				kit.internalAdapter.recordSimulatedResult(
					clock.id,
					id,
					"success",
					new Date("2030-01-01Z"),
				),
			),
		);
		for (const id of ids) {
			expect(await kit.internalAdapter.findSimulatedResult(clock.id, id)).toBe(
				"success",
			);
		}
		expect(
			await kit.internalAdapter.findSimulatedResult(clock.id, "ws_CO_none"),
		).toBeNull();
	});

	it("hides a deleted clock and soft-deletes its customers", async () => {
		const clock = await kit.internalAdapter.createTestClock({
			name: "del",
			frozen_time: new Date("2030-01-01Z"),
		});
		const customer = await kit.internalAdapter.createCustomer({
			email: "del@example.com",
			first_name: "D",
			last_name: "L",
			phone_number: "254708000001",
			test_clock_id: clock.id,
		});
		expect(customer.test_clock_id).toBe(clock.id);
		expect(await kit.internalAdapter.countTestClockCustomers(clock.id)).toBe(1);
		expect(await kit.internalAdapter.softDeleteTestClock(clock.id)).toBe(true);
		expect(await kit.internalAdapter.findTestClockById(clock.id)).toBeNull();
		expect(await kit.internalAdapter.findCustomerById(customer.id)).toBeNull();
		expect(await kit.internalAdapter.softDeleteTestClock(clock.id)).toBe(false);
		const listed = await kit.internalAdapter.listTestClocks({ limit: 100 });
		expect(listed.data.map((c) => c.id)).not.toContain(clock.id);
	});
});
