import * as z from "zod";

import type { TestClockDetail, TestClockListRow } from "./contract";
import type { DomainContext, DomainWhere } from "./read";

const TEST_CLOCK_ID_PREFIX = "clock_";
const ENDED_SUBSCRIPTION_STATUSES = ["CANCELED", "INCOMPLETE_EXPIRED"];

export const readTestClockSchedules = (
	ctx: DomainContext,
	clocks: ReadonlyArray<{ id: string; frozenTime: string }>,
): Promise<Array<Pick<TestClockListRow, "subscriptionCount" | "nextEvent">>> =>
	Promise.all(
		clocks.map(async (clock) => {
			const rows = await ctx.adapter.findMany({
				model: "subscriptions",
				where: [
					{
						field: "test_clock_id",
						value: clock.id.startsWith(TEST_CLOCK_ID_PREFIX)
							? clock.id.slice(TEST_CLOCK_ID_PREFIX.length)
							: clock.id,
					},
				],
				limit: Number.MAX_SAFE_INTEGER,
			});
			const live = rows.filter(
				(row) => !ENDED_SUBSCRIPTION_STATUSES.includes(row.status ?? ""),
			);
			const frozen = Date.parse(clock.frozenTime);
			const upcoming = live.flatMap((row) => {
				const trialing = row.status === "TRIALING" && row.trial_end != null;
				const at = trialing ? row.trial_end : (row.current_period_end ?? null);
				return at == null || at.getTime() <= frozen
					? []
					: [
							{
								kind: trialing ? ("trial_end" as const) : ("renewal" as const),
								at,
							},
						];
			});
			const first = upcoming.sort((a, b) => a.at.getTime() - b.at.getTime())[0];
			return {
				subscriptionCount: live.length,
				nextEvent:
					first === undefined
						? null
						: { kind: first.kind, at: first.at.toISOString() },
			};
		}),
	);

type ClockEventRow = {
	id: string;
	type: string;
	data: unknown;
	created_at: Date;
};

export type ClockSubscriptionRow = {
	id?: string;
	customer_id?: string | null;
	status?: string | null;
	current_period_end?: Date | null;
	trial_end?: Date | null;
};

const CLOCK_ADVANCING = "test_clock.advancing";
const CLOCK_SETTLED = ["test_clock.ready", "test_clock.failed"];
const ADVANCES_SHOWN = 10;
const CAUSED_EVENTS_LIMIT = 500;

const frozenTimeDataSchema = z.object({ frozen_time: z.number().finite() });
const advanceTargetDataSchema = z.object({
	advance_target: z.number().finite(),
});

const clockSeconds = (
	data: unknown,
	key: "frozen_time" | "advance_target",
): string | null => {
	if (key === "frozen_time") {
		const parsed = frozenTimeDataSchema.safeParse(data);
		return parsed.success
			? new Date(parsed.data.frozen_time * 1000).toISOString()
			: null;
	}
	const parsed = advanceTargetDataSchema.safeParse(data);
	return parsed.success
		? new Date(parsed.data.advance_target * 1000).toISOString()
		: null;
};

export const upcomingClockEvents = (
	subscriptions: TestClockDetail["subscriptions"],
	frozenTime: string,
): TestClockDetail["upcoming"] => {
	const frozen = Date.parse(frozenTime);
	return subscriptions
		.filter((row) => !ENDED_SUBSCRIPTION_STATUSES.includes(row.status))
		.flatMap((row) => {
			const trialing = row.status === "TRIALING" && row.trialEnd !== null;
			const at = trialing ? row.trialEnd : row.currentPeriodEnd;
			return at === null || Date.parse(at) <= frozen
				? []
				: [
						{
							kind: trialing ? ("trial_end" as const) : ("renewal" as const),
							at,
							subscriptionId: row.id,
							customerId: row.customerId,
						},
					];
		})
		.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
		.slice(0, ADVANCES_SHOWN);
};

export const clockSubscriptions = (
	subscriptions: ReadonlyArray<ClockSubscriptionRow>,
): TestClockDetail["subscriptions"] =>
	subscriptions.map((row) => ({
		id: `sub_${row.id ?? ""}`,
		customerId: `cus_${row.customer_id ?? ""}`,
		status: row.status ?? "",
		currentPeriodEnd: row.current_period_end?.toISOString() ?? null,
		trialEnd: row.trial_end?.toISOString() ?? null,
	}));

export const readTestClockAdvances = async (
	ctx: DomainContext,
	testClockId: string,
	ownedObjectIds: ReadonlyArray<string>,
): Promise<TestClockDetail["advances"]> => {
	const physical = testClockId.startsWith(TEST_CLOCK_ID_PREFIX)
		? testClockId.slice(TEST_CLOCK_ID_PREFIX.length)
		: testClockId;
	const found = await ctx.adapter.findMany({
		model: "events",
		where: [
			{ field: "object_type", value: "test_clock" },
			{
				field: "object_id",
				value: [physical, `${TEST_CLOCK_ID_PREFIX}${physical}`],
				operator: "in",
			},
			{
				field: "type",
				value: [CLOCK_ADVANCING, ...CLOCK_SETTLED],
				operator: "in",
			},
		],
		limit: 200,
		sortBy: { field: "created_at", direction: "desc" },
	});

	const advances: Array<
		Omit<TestClockDetail["advances"][number], "caused"> & { end: Date | null }
	> = [];
	let pending: ClockEventRow | null = null;
	for (const row of [...found].reverse()) {
		if (
			row.id === undefined ||
			row.type === undefined ||
			row.created_at === undefined
		) {
			continue;
		}
		const event: ClockEventRow = {
			id: row.id,
			type: row.type,
			data: row.data,
			created_at: row.created_at,
		};
		if (event.type === CLOCK_ADVANCING) {
			pending ??= event;
			continue;
		}
		if (pending === null) continue;
		const from = clockSeconds(pending.data, "frozen_time");
		const to = clockSeconds(pending.data, "advance_target");
		if (from !== null && to !== null) {
			advances.push({
				id: `evt_${pending.id}`,
				startedAt: pending.created_at.toISOString(),
				from,
				to,
				outcome: event.type === "test_clock.ready" ? "ready" : "failed",
				finishedAt: event.created_at.toISOString(),
				reachedTime: clockSeconds(event.data, "frozen_time"),
				end: event.created_at,
			});
		}
		pending = null;
	}
	if (pending !== null) {
		const from = clockSeconds(pending.data, "frozen_time");
		const to = clockSeconds(pending.data, "advance_target");
		if (from !== null && to !== null) {
			advances.push({
				id: `evt_${pending.id}`,
				startedAt: pending.created_at.toISOString(),
				from,
				to,
				outcome: "advancing",
				finishedAt: null,
				reachedTime: null,
				end: null,
			});
		}
	}

	return Promise.all(
		advances
			.slice(-ADVANCES_SHOWN)
			.reverse()
			.map(async ({ end, ...advance }) => {
				const where: DomainWhere[] = [
					{ field: "object_id", value: [...ownedObjectIds], operator: "in" },
					{
						field: "created_at",
						value: new Date(advance.startedAt),
						operator: "gte",
					},
				];
				if (end !== null) {
					where.push({
						field: "created_at",
						value: new Date(end.getTime() + 1),
						operator: "lt",
					});
				}
				const events =
					ownedObjectIds.length === 0
						? []
						: await ctx.adapter.findMany({
								model: "events",
								where,
								limit: CAUSED_EVENTS_LIMIT,
							});
				const counts = new Map<string, number>();
				for (const event of events) {
					if (
						event.type === undefined ||
						event.type.startsWith("test_clock.")
					) {
						continue;
					}
					counts.set(event.type, (counts.get(event.type) ?? 0) + 1);
				}
				return {
					...advance,
					caused: [...counts.entries()]
						.map(([type, count]) => ({ type, count }))
						.sort((a, b) => b.count - a.count || a.type.localeCompare(b.type)),
				};
			}),
	);
};
