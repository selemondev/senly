import { describe, expect, it } from "vitest";

import type { DomainContext, DomainWhere } from "../src/lanes/domain/read";
import { readTestClockSchedules } from "../src/lanes/domain/read-clock-schedule";

const CLOCK_UUID = "0199a0a0-0000-7000-8000-000000000070";
const FROZEN = "2026-01-01T00:00:00.000Z";

type ScheduleSubscriptionRow = {
	status: string;
	current_period_end: Date | null;
	trial_end: Date | null;
};

type FindManyQuery = {
	model: string;
	where?: DomainWhere[];
	limit?: number;
};

const ctxWith = (
	rows: ReadonlyArray<ScheduleSubscriptionRow>,
	asked: FindManyQuery[] = [],
): DomainContext =>
	// SAFETY: partial DomainContext test double implementing only adapter.findMany used by readTestClockSchedules.
	({
		adapter: {
			findMany: async (query: FindManyQuery) => {
				asked.push(query);
				return rows;
			},
		},
	}) as never;

describe("readTestClockSchedules", () => {
	it("counts live subscriptions and picks the earliest upcoming event", async () => {
		const asked: FindManyQuery[] = [];
		const [schedule] = await readTestClockSchedules(
			ctxWith(
				[
					{
						status: "ACTIVE",
						current_period_end: new Date("2026-02-01T00:00:00Z"),
						trial_end: null,
					},
					{
						status: "TRIALING",
						current_period_end: new Date("2026-03-01T00:00:00Z"),
						trial_end: new Date("2026-01-15T00:00:00Z"),
					},
					{
						status: "CANCELED",
						current_period_end: new Date("2026-01-02T00:00:00Z"),
						trial_end: null,
					},
				],
				asked,
			),
			[{ id: `clock_${CLOCK_UUID}`, frozenTime: FROZEN }],
		);
		expect(schedule).toEqual({
			subscriptionCount: 2,
			nextEvent: { kind: "trial_end", at: "2026-01-15T00:00:00.000Z" },
		});
		expect(asked).toEqual([
			{
				model: "subscriptions",
				where: [{ field: "test_clock_id", value: CLOCK_UUID }],
				limit: Number.MAX_SAFE_INTEGER,
			},
		]);
	});

	it("reports a renewal and ignores dates the clock has already passed", async () => {
		const [schedule] = await readTestClockSchedules(
			ctxWith([
				{
					status: "ACTIVE",
					current_period_end: new Date("2025-12-01T00:00:00Z"),
					trial_end: null,
				},
				{
					status: "PAST_DUE",
					current_period_end: new Date("2026-04-01T00:00:00Z"),
					trial_end: null,
				},
			]),
			[{ id: `clock_${CLOCK_UUID}`, frozenTime: FROZEN }],
		);
		expect(schedule).toEqual({
			subscriptionCount: 2,
			nextEvent: { kind: "renewal", at: "2026-04-01T00:00:00.000Z" },
		});
	});

	it("answers none for a clock without subscriptions", async () => {
		const [schedule] = await readTestClockSchedules(ctxWith([]), [
			{ id: `clock_${CLOCK_UUID}`, frozenTime: FROZEN },
		]);
		expect(schedule).toEqual({ subscriptionCount: 0, nextEvent: null });
	});
});
