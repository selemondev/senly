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

import { usageAlertCreateSchema } from "@/core/schemas";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import { createMeteringKit, type MeteringSeeds } from "./kit";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)(
	"updating a usage alert (real PostgreSQL)",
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

		const seedAlert = async () => {
			const tiered = await seeds.seedTieredPrice();
			const customer = await seeds.seedCustomer();
			const subscription = await seeds.subscribe(customer.id, [tiered.id]);
			const item = seeds.itemOf(subscription, tiered.id);
			return kit.internalAdapter.createUsageAlert(
				usageAlertCreateSchema.parse({
					subscription_item_id: item.id,
					limit: 10_000,
					thresholds: [{ type: "UNITS", value: 8_000 }],
					channels: ["email"],
					metadata: { plan: "starter" },
				}),
			);
		};

		test("an edit changes the limit, thresholds, channels, hard cap and metadata", async () => {
			const alert = await seedAlert();

			const updated = await kit.internalAdapter.updateUsageAlert(alert.id, {
				limit: 12_000,
				thresholds: [{ type: "PERCENT", value: 90 }],
				channels: [],
				stop_at_limit: true,
				metadata: { plan: "growth" },
			});

			expect(updated).toMatchObject({
				id: alert.id,
				limit: 12_000,
				thresholds: [{ type: "PERCENT", value: 90 }],
				channels: [],
				stop_at_limit: true,
				metadata: { plan: "growth" },
				created_at: alert.created_at,
			});
		});

		test("fields left out keep their value", async () => {
			const alert = await seedAlert();

			const updated = await kit.internalAdapter.updateUsageAlert(alert.id, {
				limit: 12_000,
			});

			expect(updated).toMatchObject({
				limit: 12_000,
				thresholds: alert.thresholds,
				channels: alert.channels,
				stop_at_limit: false,
				metadata: alert.metadata,
			});
		});

		test("an edit that leaves a hard cap without a limit fails like creation", async () => {
			const alert = await seedAlert();

			const failure = await kit.internalAdapter
				.updateUsageAlert(alert.id, { limit: null, stop_at_limit: true })
				.then(
					() => null,
					(cause: unknown) => cause,
				);

			expect(failure).toBeInstanceOf(ApiError);
			if (!(failure instanceof ApiError)) throw new Error("expected ApiError");
			expect(failure.errorCode).toBe("VALIDATION_ERROR");
			expect(failure.statusCode).toBe(400);
			expect(
				(await kit.internalAdapter.findUsageAlertById(alert.id))?.limit,
			).toBe(10_000);
		});

		test("an edit of an unknown alert answers null", async () => {
			expect(
				await kit.internalAdapter.updateUsageAlert(`ua_${randomUUID()}`, {
					limit: 5,
				}),
			).toBeNull();
		});
	},
);
