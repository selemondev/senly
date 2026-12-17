import { BenefitType, EventsEnum, UsageAggregation } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { meterCreateSchema } from "@/core/schemas";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const unavailable = testClockUnavailable();

type ErrorBody = { error: { code: string; type: string } };

describe.skipIf(unavailable !== null)(
	"meter credit expiry through the API and a test clock (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const seedMeter = () => {
			const suffix = crypto.randomUUID().slice(0, 8);
			return app.context.internalAdapter.createMeter(
				meterCreateSchema.parse({
					name: `Clock calls ${suffix}`,
					slug: `clock_calls_${suffix}`,
					event_name: `clock.call.${suffix}`,
					aggregation: UsageAggregation.SUM,
					aggregation_property: "quantity",
					active: true,
				}),
			);
		};

		const remaining = async (creditId: string) => {
			const { rows } = await app.database.pool.query<{ remaining: string }>(
				"select remaining from customer_meter_credit_remainders where customer_meter_credit_id = $1",
				[stripPrefix(creditId)],
			);
			return Number(rows[0]?.remaining);
		};

		const expiredAdjustments = async (creditId: string) => {
			const { rows } = await app.database.pool.query<{ amount: string }>(
				"select amount from customer_meter_credit_adjustments where customer_meter_credit_id = $1 and reason = 'credit_expired'",
				[stripPrefix(creditId)],
			);
			return rows.map((row) => Number(row.amount));
		};

		const stateChanges = async (customerId: string) =>
			(await app.events(EventsEnum.CUSTOMER_STATE_CHANGED)).filter(
				(event) => event.object_id === stripPrefix(customerId),
			).length;

		test("a credit expires when the clock reaches its exact expiry time, not before", async () => {
			const clock = await app.clock(
				"credit expiry",
				new Date("2030-01-01T00:00:00Z"),
			);
			const customer = await app.customer(clock.id, "254708000051");
			const meter = await seedMeter();
			const credit =
				await app.context.internalAdapter.insertCustomerMeterCredit({
					customer_id: customer.id,
					meter_id: meter.id,
					amount: 50,
					expires_in_days: 3,
				});
			const changesBefore = await stateChanges(customer.id);

			await app.advance(clock.id, new Date("2030-01-03T23:59:59Z"));
			const beforeExpiry = {
				remaining: await remaining(credit.id),
				expired: await expiredAdjustments(credit.id),
				changes: (await stateChanges(customer.id)) - changesBefore,
			};
			await app.advance(clock.id, new Date("2030-01-04T00:00:00Z"));
			const atExpiry = await app.waitFor(
				async () => ({
					remaining: await remaining(credit.id),
					expired: await expiredAdjustments(credit.id),
					changes: (await stateChanges(customer.id)) - changesBefore,
				}),
				(state) => state.remaining === 0,
			);

			expect(beforeExpiry).toEqual({ remaining: 50, expired: [], changes: 0 });
			expect(atExpiry).toEqual({ remaining: 0, expired: [-50], changes: 1 });
		}, 120_000);

		test.each([
			{ expiresDays: 0, status: 400 },
			{ expiresDays: 3651, status: 400 },
			{ expiresDays: 1, status: 201 },
			{ expiresDays: 3650, status: 201 },
		])(
			"a credits benefit with expires_days $expiresDays answers $status",
			async ({ expiresDays, status }) => {
				const suffix = crypto.randomUUID().slice(0, 8);
				const meter = await seedMeter();

				const result = await app.request<ErrorBody>("POST", "/benefits", {
					type: BenefitType.CREDITS,
					name: `Pack ${suffix}`,
					slug: `pack-${suffix}`,
					properties: {
						meter_slug: meter.slug,
						units: 10,
						expires_days: expiresDays,
					},
				});

				expect(result.status, JSON.stringify(result.json)).toBe(status);
				if (status === 400) {
					expect(result.json.error.type).toBe("invalid_request_error");
				}
			},
			60_000,
		);
	},
);
