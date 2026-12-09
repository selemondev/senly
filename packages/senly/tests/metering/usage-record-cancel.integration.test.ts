import { randomUUID } from "node:crypto";

import { ApiError } from "@senly/errors";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { usageAlertCreateSchema } from "@/core/schemas";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import { createMeteringKit, HOUR_MS, type MeteringSeeds } from "./kit";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)(
	"canceling a usage record (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let seeds: MeteringSeeds;

		beforeAll(async () => {
			kit = await createTestDatabase();
			seeds = createMeteringKit(kit);
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		const seedItem = async () => {
			const window = seeds.period();
			const tiered = await seeds.seedTieredPrice();
			const licensed = await seeds.seedLicensedPrice();
			const customer = await seeds.seedCustomer();
			const subscription = await seeds.subscribe(customer.id, [
				licensed.id,
				tiered.id,
			]);
			await seeds.setPeriod(subscription.id, window.start, window.end);
			return {
				window,
				subscription,
				item: seeds.itemOf(subscription, tiered.id),
			};
		};

		const record = (itemId: string, quantity: number, recordedAt?: number) =>
			kit.internalAdapter.createUsageRecord({
				subscription_item_id: itemId,
				quantity,
				recorded_at: recordedAt,
				idempotency_key: randomUUID(),
			});

		const failureOf = async (action: Promise<unknown>) => {
			const error = await action.then(
				() => null,
				(cause: unknown) => cause,
			);
			expect(error).toBeInstanceOf(ApiError);
			if (!(error instanceof ApiError)) {
				throw new Error("Expected ApiError");
			}
			return error;
		};

		test("a canceled record leaves the renewal invoice and a kept record still bills", async () => {
			const { window, subscription, item } = await seedItem();
			const recordedAt = Math.floor((window.end.getTime() - HOUR_MS) / 1000);
			const kept = await record(item.id, 3, recordedAt);
			const mistaken = await record(item.id, 7, recordedAt + 1);

			const canceled = await kit.internalAdapter.cancelUsageRecord(mistaken.id);

			expect(canceled).toMatchObject({
				id: mistaken.id,
				canceled_at: expect.any(Number),
			});
			expect(kept.canceled_at).toBeNull();
			const renewal = await seeds.closePeriod(subscription.id, window);
			expect(renewal.lines).toHaveLength(1);
			expect(renewal.lines[0]).toMatchObject({
				description: expect.stringContaining("3 reported units"),
				quantity: 3,
				amount: 30,
			});
		});

		test("a record canceled alone bills no usage line at renewal", async () => {
			const { window, subscription, item } = await seedItem();
			const only = await record(
				item.id,
				7,
				Math.floor((window.end.getTime() - HOUR_MS) / 1000),
			);

			await kit.internalAdapter.cancelUsageRecord(only.id);

			const renewal = await seeds.closePeriod(subscription.id, window);
			expect(renewal.lines).toHaveLength(0);
		});

		test("a canceled record leaves the record list and the stored sum", async () => {
			const { subscription, item } = await seedItem();
			const kept = await record(item.id, 3);
			const mistaken = await record(item.id, 7);

			await kit.internalAdapter.cancelUsageRecord(mistaken.id);

			const listed = await kit.internalAdapter.listUsageRecords(
				undefined,
				undefined,
				undefined,
				{ subscription_id: subscription.id },
			);
			expect(listed.data.map((entry) => entry.id)).toEqual([kept.id]);
			const stored = await kit.internalAdapter.findUsageRecordById(mistaken.id);
			expect(stored?.canceled_at).not.toBeNull();
		});

		test("a canceled record stops counting toward a hard usage limit", async () => {
			const { item } = await seedItem();
			await kit.internalAdapter.createUsageAlert(
				usageAlertCreateSchema.parse({
					subscription_item_id: item.id,
					limit: 10,
					stop_at_limit: true,
				}),
			);
			const first = await record(item.id, 10);
			const refused = await failureOf(record(item.id, 5));
			expect(refused.errorCode).toBe("USAGE_LIMIT_REACHED");

			await kit.internalAdapter.cancelUsageRecord(first.id);

			const accepted = await record(item.id, 5);
			expect(accepted.quantity).toBe(5);
		});

		test("a second cancel returns the canceled record unchanged", async () => {
			const { item } = await seedItem();
			const created = await record(item.id, 4);

			const first = await kit.internalAdapter.cancelUsageRecord(created.id);
			const second = await kit.internalAdapter.cancelUsageRecord(created.id);

			expect(second).toEqual(first);
			expect(first?.canceled_at).not.toBeNull();
		});

		test("a cancel answers null for an unknown record", async () => {
			const unknown = `mbur_${randomUUID()}`;

			expect(await kit.internalAdapter.cancelUsageRecord(unknown)).toBeNull();
		});

		test("a cancel after 24 hours fails with USAGE_RECORD_CANCEL_WINDOW_CLOSED", async () => {
			const { item } = await seedItem();
			const created = await record(item.id, 4);
			await kit.pool.query(
				"update usage_records set created_at = created_at - interval '25 hours' where id = $1",
				[stripPrefix(created.id)],
			);

			const failure = await failureOf(
				kit.internalAdapter.cancelUsageRecord(created.id),
			);

			expect(failure.errorCode).toBe("USAGE_RECORD_CANCEL_WINDOW_CLOSED");
			expect(failure.statusCode).toBe(409);
		});

		test("a cancel after the period is invoiced fails with USAGE_RECORD_PERIOD_INVOICED", async () => {
			const { window, subscription, item } = await seedItem();
			const created = await record(
				item.id,
				4,
				Math.floor((window.end.getTime() - HOUR_MS) / 1000),
			);
			await seeds.closePeriod(subscription.id, window);

			const failure = await failureOf(
				kit.internalAdapter.cancelUsageRecord(created.id),
			);

			expect(failure.errorCode).toBe("USAGE_RECORD_PERIOD_INVOICED");
			expect(failure.statusCode).toBe(409);
		});
	},
);
