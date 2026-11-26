import { SubscriptionScheduleStatus } from "@senly/shared";
import { uuidv7 } from "uuidv7";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)(
	"cancelSubscriptionSchedule (real PostgreSQL)",
	() => {
		let kit: TestDatabase;

		beforeAll(async () => {
			kit = await createTestDatabase();
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		const seedSchedule = async (status: SubscriptionScheduleStatus) => {
			const [customerId, subscriptionId, scheduleId] = [
				uuidv7(),
				uuidv7(),
				uuidv7(),
			];
			await kit.pool.query(
				`insert into customers (id, first_name, email, updated_at)
				 values ($1, 'Kamau', 'kamau@example.com', now())`,
				[customerId],
			);
			await kit.pool.query(
				`insert into subscriptions
				   (currency, id, customer_id, current_period_start, current_period_end)
				 values ('KES', $1, $2, now(), now() + interval '30 days')`,
				[subscriptionId, customerId],
			);
			await kit.pool.query(
				`insert into subscription_schedules
				   (id, subscription_id, customer_id, status, next_phase_at,
				    completed_at, updated_at)
				 values ($1, $2, $3, $4, now() + interval '30 days', $5, now())`,
				[
					scheduleId,
					subscriptionId,
					customerId,
					status,
					status === SubscriptionScheduleStatus.COMPLETED ? new Date() : null,
				],
			);
			return scheduleId;
		};

		test("cancels a PENDING schedule once", async () => {
			const scheduleId = await seedSchedule(SubscriptionScheduleStatus.PENDING);

			const canceled =
				await kit.internalAdapter.cancelSubscriptionSchedule(scheduleId);

			expect(canceled).toMatchObject({
				status: SubscriptionScheduleStatus.CANCELED,
				next_phase_at: null,
			});
			expect(canceled?.canceled_at).not.toBeNull();
			expect(
				await kit.internalAdapter.cancelSubscriptionSchedule(scheduleId),
			).toBeNull();
		});

		test("leaves a COMPLETED schedule as it is", async () => {
			const scheduleId = await seedSchedule(
				SubscriptionScheduleStatus.COMPLETED,
			);

			expect(
				await kit.internalAdapter.cancelSubscriptionSchedule(scheduleId),
			).toBeNull();
			const { rows } = await kit.pool.query<{ status: string }>(
				"select status from subscription_schedules where id = $1",
				[scheduleId],
			);
			expect(rows[0]?.status).toBe(SubscriptionScheduleStatus.COMPLETED);
		});
	},
);
