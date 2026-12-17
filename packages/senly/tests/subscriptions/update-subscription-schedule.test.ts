import { EventsEnum, SubscriptionScheduleStatus } from "@senly/shared";
import { describe, expect, test } from "vitest";

import { createSubscriptionScheduleMethods } from "@/core/db/adapters/internal/subscription-schedules";
import type { SubscriptionScheduleResponse } from "@/core/schemas";
import { subscriptionScheduleUpdateSchema } from "@/core/schemas";
import {
	subscriptionScheduleEditedEvent,
	subscriptionScheduleEvent,
} from "@/core/subscriptions/schedule-events";
import { partialFake } from "@/test-support/partial-fake";

type Cell =
	| string
	| number
	| boolean
	| Date
	| null
	| undefined
	| readonly Cell[]
	| { readonly [key: string]: Cell };
type Row = Record<string, Cell>;
type Condition = { field: string; value: Cell; operator?: string };

const SUBSCRIPTION_ID = "0198d6b2-0000-7000-8000-000000000010";
const SCHEDULE_ID = "0198d6b2-0000-7000-8000-000000000050";
const PRICE_ID = "0198d6b2-0000-7000-8000-000000000020";
const PERIOD_END = new Date("2030-03-01T00:00:00.000Z");

const matches = (row: Row, where: Condition[]) =>
	where.every(({ field, value, operator }) =>
		operator === "in"
			? Array.isArray(value) && value.includes(row[field])
			: row[field] === value,
	);

const build = (status: SubscriptionScheduleStatus, appliedPhases = 0) => {
	const tables = {
		subscription_schedules: [
			{
				id: SCHEDULE_ID,
				subscription_id: SUBSCRIPTION_ID,
				customer_id: "0198d6b2-0000-7000-8000-000000000001",
				status,
				applied_phases: appliedPhases,
				next_phase_at: PERIOD_END,
				phases: [
					{
						start_at: PERIOD_END.getTime() / 1000,
						iterations: null,
						items: [{ price_id: PRICE_ID, quantity: 3 }],
						applied_at: null,
					},
				],
				metadata: {},
				completed_at: null,
				canceled_at: null,
				failed_at: null,
				last_error: null,
				created_at: new Date("2030-01-01T00:00:00.000Z"),
				updated_at: new Date("2030-01-01T00:00:00.000Z"),
			},
		],
		subscriptions: [
			{
				id: SUBSCRIPTION_ID,
				current_period_end: PERIOD_END,
				billing_cycle_anchor: PERIOD_END,
				billing_time_zone: "Africa/Nairobi",
			},
		],
		subscription_items: [
			{ id: "item", subscription_id: SUBSCRIPTION_ID, price_id: PRICE_ID },
		],
		prices: [
			{ id: PRICE_ID, billing_interval: "MONTH", billing_interval_count: 1 },
		],
	};
	const rowsFor = (table: string): Row[] => {
		switch (table) {
			case "subscription_schedules":
				return tables.subscription_schedules;
			case "subscriptions":
				return tables.subscriptions;
			case "subscription_items":
				return tables.subscription_items;
			case "prices":
				return tables.prices;
			default:
				throw new Error(`unexpected table ${table}`);
		}
	};
	const ops = {
		findOne: async (table: string, where: Condition[]) =>
			rowsFor(table).find((row) => matches(row, where)) ?? null,
		findMany: async (table: string, where: Condition[]) =>
			rowsFor(table).filter((row) => matches(row, where)),
		update: async (table: string, where: Condition[], data: Row) => {
			const rows = rowsFor(table);
			const index = rows.findIndex((candidate) => matches(candidate, where));
			if (index === -1) return null;
			rows[index] = { ...rows[index]!, ...data };
			return rows[index];
		},
		create: async () => {
			throw new Error("not used");
		},
		count: async () => 0,
	};
	const methods = createSubscriptionScheduleMethods({
		// SAFETY: the fake implements only the operations the schedule edit reads and writes.
		ops: ops as never,
		lockSubscription: async () => null,
		endOrRemoveSubscriptionItem: async () => undefined,
		keysetPage: async () => {
			throw new Error("not used");
		},
		createTimestampPair: () => ({
			created_at: new Date(),
			updated_at: new Date(),
		}),
	});
	return { methods, tables };
};

const plan = (quantity: number, iterations: number | null) => ({
	iterations,
	items: [{ price_id: `price_${PRICE_ID}`, quantity }],
});

describe("updateSubscriptionSchedulePhases", () => {
	test("replaces the phases of a PENDING schedule and keeps its id", async () => {
		const { methods } = build(SubscriptionScheduleStatus.PENDING);
		const edited = await methods.updateSubscriptionSchedulePhases(SCHEDULE_ID, [
			plan(5, 2),
			plan(8, null),
		]);
		expect(edited).not.toBeNull();
		expect(edited!.schedule.id).toBe(`ss_${SCHEDULE_ID}`);
		expect(edited!.schedule.status).toBe(SubscriptionScheduleStatus.PENDING);
		expect(
			edited!.schedule.phases.map((phase) => phase.items[0]!.quantity),
		).toEqual([5, 8]);
		expect(
			edited!.previous.phases.map((phase) => phase.items[0]!.quantity),
		).toEqual([3]);
		expect(edited!.schedule.phases[0]!.start_date).toBe(
			PERIOD_END.getTime() / 1000,
		);
		expect(edited!.schedule.phases[1]!.start_date).toBeGreaterThan(
			edited!.schedule.phases[0]!.start_date,
		);
		expect(edited!.schedule.next_phase_at).toBe(PERIOD_END.getTime() / 1000);
	});

	test.each([
		SubscriptionScheduleStatus.COMPLETED,
		SubscriptionScheduleStatus.FAILED,
		SubscriptionScheduleStatus.CANCELED,
	])("returns null for a %s schedule and leaves its phases", async (status) => {
		const { methods, tables } = build(status);
		expect(
			await methods.updateSubscriptionSchedulePhases(SCHEDULE_ID, [
				plan(5, null),
			]),
		).toBeNull();
		expect(tables.subscription_schedules[0]!.phases.length).toBe(1);
		expect(
			tables.subscription_schedules[0]!.phases[0]!.items[0]!.quantity,
		).toBe(3);
	});

	test("returns null for an unknown schedule", async () => {
		const { methods } = build(SubscriptionScheduleStatus.PENDING);
		expect(
			await methods.updateSubscriptionSchedulePhases(
				"0198d6b2-0000-7000-8000-0000000000ff",
				[plan(5, null)],
			),
		).toBeNull();
	});
});

describe("subscriptionScheduleEditedEvent", () => {
	const meta = { apiVersion: "2026-11-26", requestId: "req_1" };
	const schedule = partialFake<SubscriptionScheduleResponse>({
		id: `ss_${SCHEDULE_ID}`,
		status: SubscriptionScheduleStatus.PENDING,
		phases: [],
		next_phase_at: 1,
		updated_at: 2,
	});

	test("is a subscription_schedule.updated event", () => {
		const event = subscriptionScheduleEditedEvent(schedule, schedule, meta);
		expect(event.type).toBe(EventsEnum.SUBSCRIPTION_SCHEDULE_UPDATED);
	});

	test("two edits in two requests get two idempotency keys", () => {
		const first = subscriptionScheduleEditedEvent(schedule, schedule, meta);
		const second = subscriptionScheduleEditedEvent(schedule, schedule, {
			...meta,
			requestId: "req_2",
		});
		expect(first.idempotency_key).not.toBe(second.idempotency_key);
	});

	test("differs from the key of a phase application", () => {
		expect(
			subscriptionScheduleEditedEvent(schedule, schedule, meta).idempotency_key,
		).not.toBe(
			subscriptionScheduleEvent(
				EventsEnum.SUBSCRIPTION_SCHEDULE_UPDATED,
				schedule,
				meta,
				schedule,
			).idempotency_key,
		);
	});
});

describe("subscriptionScheduleUpdateSchema", () => {
	test("requires iterations on every phase but the last", () => {
		const priceId = `price_${PRICE_ID}`;
		expect(
			subscriptionScheduleUpdateSchema.safeParse({
				phases: [
					{ items: [{ price_id: priceId }] },
					{ items: [{ price_id: priceId }] },
				],
			}).success,
		).toBe(false);
		expect(
			subscriptionScheduleUpdateSchema.safeParse({
				phases: [
					{ items: [{ price_id: priceId }], iterations: 1 },
					{ items: [{ price_id: priceId, quantity: 5 }] },
				],
			}).success,
		).toBe(true);
	});
});
