import { ApiError } from "@senly/errors";
import { subscriptionScheduleLifecycle } from "@senly/machines/subscription_schedule/subscription_schedule.transition.machine";
import { SeatStatus, SubscriptionScheduleStatus } from "@senly/shared";

import { now } from "@/core/context/clock";
import type { AdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix, toUnix } from "@/core/db/utils";
import {
	additionalDiscountIdsColumn,
	subscriptionDiscountIds,
} from "@/core/discounts/stored-stack";
import type { SubscriptionScheduleResponse } from "@/core/schemas";
import { subscriptionScheduleLastErrorSchema } from "@/core/schemas";
import {
	phaseDiscountStack,
	type StoredSchedulePhase,
	schedulePhaseStarts,
	schedulePriceProblem,
	storedSchedulePhasesSchema,
} from "@/core/subscriptions/schedule-phases";
import type {
	InternalAdapter,
	SubscriptionSchedulePhasePlan,
	SubscriptionScheduleTransition,
} from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import type {
	DbPrice,
	DbSubscription,
	DbSubscriptionItem,
	DbSubscriptionSchedule,
} from "@/core/types/db/schema/db";
import type { Metadata } from "@/core/utils/metadata";

import { createBillingThresholds } from "./billing-thresholds";
import type { KeysetPager } from "./pagination";

const PHASE_APPLICABLE_SCHEDULE_STATUSES =
	subscriptionScheduleLifecycle.sources({
		type: "APPLY_PHASE",
		finalPhase: false,
	});

const FAILABLE_SCHEDULE_STATUSES = subscriptionScheduleLifecycle.sources({
	type: "FAIL",
});

const CANCELABLE_SCHEDULE_STATUSES = subscriptionScheduleLifecycle.sources({
	type: "CANCEL",
});

const EDITABLE_SCHEDULE_STATUSES = subscriptionScheduleLifecycle.sources({
	type: "EDIT",
});

type SubscriptionScheduleMethodKeys =
	| "createSubscriptionSchedule"
	| "findSubscriptionScheduleById"
	| "findPendingSubscriptionSchedule"
	| "findPendingSubscriptionPhases"
	| "listSubscriptionSchedules"
	| "cancelSubscriptionSchedule"
	| "updateSubscriptionSchedulePhases"
	| "applyDueSubscriptionSchedule";

export interface SubscriptionScheduleMethodDeps {
	ops: Pick<
		AdapterOperations,
		"create" | "findOne" | "findMany" | "findAll" | "update" | "count"
	>;
	lockSubscription: InternalAdapter["lockSubscription"];
	endOrRemoveSubscriptionItem: (
		item: DbSubscriptionItem,
		endedAt: Date,
	) => Promise<void>;
	keysetPage: KeysetPager;
	createTimestampPair: () => { created_at: Date; updated_at: Date };
}

type ScheduleFailure = { code: string; message: string };

const readPhases = (row: DbSubscriptionSchedule): StoredSchedulePhase[] =>
	storedSchedulePhasesSchema.parse(row.phases);

export const subscriptionScheduleResponse = (
	row: DbSubscriptionSchedule,
): SubscriptionScheduleResponse => {
	const phases = readPhases(row);
	const lastError = subscriptionScheduleLastErrorSchema.safeParse(
		row.last_error,
	);
	return {
		id: addPrefix("subscription_schedules", row.id),
		object: "subscription_schedule",
		subscription_id: addPrefix("subscriptions", row.subscription_id),
		customer_id: addPrefix("customers", row.customer_id),
		status: row.status,
		phases: phases.map((phase, index) => ({
			start_date: phase.start_at,
			end_date: phases[index + 1]?.start_at ?? null,
			iterations: phase.iterations,
			items: phase.items.map((item) => ({
				price_id: addPrefix("prices", item.price_id),
				quantity: item.quantity,
			})),
			discounts: phase.discount_ids.map((discountId) => ({
				discount_id: addPrefix("discounts", discountId),
			})),
			applied_at: phase.applied_at,
		})),
		next_phase_at: toUnix(row.next_phase_at),
		completed_at: toUnix(row.completed_at),
		canceled_at: toUnix(row.canceled_at),
		failed_at: toUnix(row.failed_at),
		last_error: lastError.success ? lastError.data : null,
		// SAFETY: subscription_schedules.metadata is validated by metadataSchema before write.
		metadata: (row.metadata ?? {}) as Metadata,
		created_at: Math.floor(row.created_at.getTime() / 1000),
		updated_at: toUnix(row.updated_at),
	};
};

type ItemPlan = {
	reuse: { item: DbSubscriptionItem; price: DbPrice; quantity: number }[];
	add: { price: DbPrice; quantity: number }[];
	drop: DbSubscriptionItem[];
};

const planItemChanges = (
	existing: DbSubscriptionItem[],
	phase: StoredSchedulePhase,
	prices: Map<string, DbPrice>,
): ItemPlan => {
	const unmatched = [...existing];
	const pending: { price: DbPrice; quantity: number }[] = [];
	const reuse: ItemPlan["reuse"] = [];
	for (const target of phase.items) {
		const price = prices.get(target.price_id)!;
		const index = unmatched.findIndex(
			(item) => item.price_id === target.price_id,
		);
		if (index === -1) {
			pending.push({ price, quantity: target.quantity });
			continue;
		}
		const [item] = unmatched.splice(index, 1);
		reuse.push({ item: item!, price, quantity: target.quantity });
	}
	const add: ItemPlan["add"] = [];
	for (const target of pending) {
		const item = unmatched.shift();
		if (item) reuse.push({ item, ...target });
		else add.push(target);
	}
	return { reuse, add, drop: unmatched };
};

export const createSubscriptionScheduleMethods = (
	deps: SubscriptionScheduleMethodDeps,
): Pick<InternalAdapter, SubscriptionScheduleMethodKeys> => {
	const {
		createTimestampPair,
		keysetPage,
		lockSubscription,
		endOrRemoveSubscriptionItem,
	} = deps;
	const { create, findOne, findAll, findMany, update, count } = deps.ops;
	const billingThresholds = createBillingThresholds(deps.ops);

	const settle = async (
		row: DbSubscriptionSchedule,
		from: SubscriptionScheduleStatus[],
		changes: Partial<DbSubscriptionSchedule>,
	) => {
		const settled = await update(
			"subscription_schedules",
			[
				{ field: "id", value: row.id },
				{ field: "status", value: from, operator: "in" },
				{ field: "applied_phases", value: row.applied_phases },
			],
			changes,
		);
		if (!settled) {
			throw new Error(
				`Subscription schedule ${row.id} changed while its phase was being applied`,
			);
		}
		return settled;
	};

	const fail = async (
		row: DbSubscriptionSchedule,
		failure: ScheduleFailure,
	): Promise<SubscriptionScheduleTransition> => ({
		outcome: "failed",
		previous: subscriptionScheduleResponse(row),
		schedule: subscriptionScheduleResponse(
			await settle(row, FAILABLE_SCHEDULE_STATUSES, {
				status: SubscriptionScheduleStatus.FAILED,
				failed_at: now(),
				next_phase_at: null,
				last_error: failure,
			}),
		),
		usageItems: null,
	});

	const planPhases = async (
		subscription: DbSubscription,
		firstStart: Date,
		anchor: Date,
		plans: SubscriptionSchedulePhasePlan[],
	): Promise<StoredSchedulePhase[]> => {
		const [firstItem] = await findMany(
			"subscription_items",
			[{ field: "subscription_id", value: subscription.id }],
			{ sortBy: { field: "created_at", direction: "asc" }, limit: 1 },
		);
		const cadence = firstItem
			? await findOne("prices", [{ field: "id", value: firstItem.price_id }])
			: null;
		if (!cadence) {
			throw new Error(`Subscription ${subscription.id} has no priced items`);
		}
		const prices = await billingThresholds.meteredPrices(
			plans.flatMap((plan) =>
				plan.items.map((item) => stripPrefix(item.price_id)),
			),
		);
		for (const plan of plans) {
			const ids = new Set(plan.items.map((item) => stripPrefix(item.price_id)));
			await billingThresholds.refuseUnsupportedBilledPrices(
				subscription.currency,
				subscription.billing_threshold_amount_gte,
				prices.filter((price) => ids.has(price.id)),
			);
		}
		const starts = schedulePhaseStarts(
			firstStart,
			anchor,
			{
				billing_interval: cadence.billing_interval,
				billing_interval_count: cadence.billing_interval_count,
			},
			plans.map((plan) => plan.iterations),
			subscription.billing_time_zone,
		);
		return plans.map((plan, index) => ({
			start_at: Math.floor(starts[index]!.getTime() / 1000),
			iterations: plan.iterations,
			items: plan.items.map((item) => ({
				price_id: stripPrefix(item.price_id),
				quantity: item.quantity,
			})),
			discount_ids: (plan.discount_ids ?? []).map(stripPrefix),
			applied_at: null,
		}));
	};

	return {
		createSubscriptionSchedule: async (schedule) => {
			await lockSubscription(schedule.subscription_id);
			const subscription = await findOne("subscriptions", [
				{ field: "id", value: schedule.subscription_id },
			]);
			if (!subscription) {
				throw new Error(`Subscription ${schedule.subscription_id} not found`);
			}
			const anchor =
				subscription.billing_cycle_anchor ?? subscription.current_period_end;
			const phases = schedule.current
				? (
						await planPhases(subscription, anchor, anchor, [
							schedule.current,
							...schedule.phases,
						])
					).map((phase, index) => {
						if (index > 0) return phase;
						const startedAt = Math.floor(
							subscription.current_period_start.getTime() / 1000,
						);
						return { ...phase, start_at: startedAt, applied_at: startedAt };
					})
				: await planPhases(
						subscription,
						subscription.current_period_end,
						anchor,
						schedule.phases,
					);
			const appliedPhases = schedule.current ? 1 : 0;
			const row = await create("subscription_schedules", {
				subscription_id: schedule.subscription_id,
				customer_id: schedule.customer_id,
				status: SubscriptionScheduleStatus.PENDING,
				phases,
				applied_phases: appliedPhases,
				next_phase_at: new Date(phases[appliedPhases]!.start_at * 1000),
				metadata: schedule.metadata ?? {},
				...createTimestampPair(),
			});
			return subscriptionScheduleResponse(row);
		},

		findSubscriptionScheduleById: async (scheduleId) => {
			const row = await findOne("subscription_schedules", [
				{ field: "id", value: scheduleId },
			]);
			return row ? subscriptionScheduleResponse(row) : null;
		},

		findPendingSubscriptionSchedule: async (subscriptionId) => {
			const row = await findOne("subscription_schedules", [
				{ field: "subscription_id", value: subscriptionId },
				{ field: "status", value: SubscriptionScheduleStatus.PENDING },
			]);
			return row ? subscriptionScheduleResponse(row) : null;
		},

		findPendingSubscriptionPhases: async (subscriptionIds) => {
			if (!subscriptionIds.length) return [];
			const rows = await findAll("subscription_schedules", [
				{ field: "subscription_id", operator: "in", value: subscriptionIds },
				{ field: "status", value: SubscriptionScheduleStatus.PENDING },
			]);
			return rows.map((row) => {
				const phase = readPhases(row)[row.applied_phases];
				if (!phase) throw new Error("Pending schedule has no upcoming phase.");
				return {
					id: addPrefix("subscriptions", row.subscription_id),
					start_date: phase.start_at,
					items: phase.items.map((item) => ({
						price_id: addPrefix("prices", item.price_id),
						quantity: item.quantity,
					})),
				};
			});
		},

		listSubscriptionSchedules: async (
			limit,
			startingAfter,
			endingBefore,
			where,
		) => {
			const filters: Where[] = [];
			if (where?.subscription_id) {
				filters.push({
					field: "subscription_id",
					value: where.subscription_id,
				});
			}
			if (where?.customer_id) {
				filters.push({ field: "customer_id", value: where.customer_id });
			}
			if (where?.status) filters.push({ field: "status", value: where.status });
			const { rows, hasMore } = await keysetPage(
				"subscription_schedules",
				filters,
				{ field: "created_at", direction: "desc" },
				{ limit, startingAfter, endingBefore },
			);
			return {
				object: "list",
				data: rows.map(subscriptionScheduleResponse),
				has_more: hasMore,
				url: "/v1/subscription_schedules",
			};
		},

		cancelSubscriptionSchedule: async (scheduleId) => {
			const row = await update(
				"subscription_schedules",
				[
					{ field: "id", value: scheduleId },
					{
						field: "status",
						value: CANCELABLE_SCHEDULE_STATUSES,
						operator: "in",
					},
				],
				{
					status: SubscriptionScheduleStatus.CANCELED,
					canceled_at: now(),
					next_phase_at: null,
				},
			);
			return row ? subscriptionScheduleResponse(row) : null;
		},

		updateSubscriptionSchedulePhases: async (scheduleId, plans) => {
			const found = await findOne("subscription_schedules", [
				{ field: "id", value: scheduleId },
			]);
			if (!found) return null;
			await lockSubscription(found.subscription_id);
			const row = await findOne("subscription_schedules", [
				{ field: "id", value: scheduleId },
				{
					field: "status",
					value: EDITABLE_SCHEDULE_STATUSES,
					operator: "in",
				},
			]);
			if (!row?.next_phase_at) return null;
			const subscription = await findOne("subscriptions", [
				{ field: "id", value: row.subscription_id },
			]);
			if (!subscription) {
				throw new Error(`Subscription ${row.subscription_id} not found`);
			}
			const replaced = await planPhases(
				subscription,
				row.next_phase_at,
				subscription.billing_cycle_anchor ?? subscription.current_period_end,
				plans,
			);
			const edited = await update(
				"subscription_schedules",
				[
					{ field: "id", value: row.id },
					{
						field: "status",
						value: EDITABLE_SCHEDULE_STATUSES,
						operator: "in",
					},
					{ field: "applied_phases", value: row.applied_phases },
				],
				{
					phases: [
						...readPhases(row).slice(0, row.applied_phases),
						...replaced,
					],
					next_phase_at: new Date(replaced[0]!.start_at * 1000),
				},
			);
			return edited
				? {
						previous: subscriptionScheduleResponse(row),
						schedule: subscriptionScheduleResponse(edited),
					}
				: null;
		},

		applyDueSubscriptionSchedule: async (subscriptionId, boundary) => {
			const row = await findOne("subscription_schedules", [
				{ field: "subscription_id", value: subscriptionId },
				{ field: "status", value: SubscriptionScheduleStatus.PENDING },
			]);
			if (!row?.next_phase_at || row.next_phase_at > boundary) return null;

			const phases = readPhases(row);
			const phase = phases[row.applied_phases];
			if (!phase) return null;

			const heldItems = await findAll(
				"subscription_items",
				[{ field: "subscription_id", value: subscriptionId }],
				{ sortBy: { field: "created_at", direction: "asc" } },
			);
			const existing = heldItems.filter((item) => !item.ended_at);
			const renewedAt = now();
			const usageEndsAt = renewedAt > boundary ? renewedAt : boundary;
			const priceIds = [
				...new Set([
					...phase.items.map((item) => item.price_id),
					...existing.map((item) => item.price_id),
				]),
			];
			const prices = new Map(
				(
					await findAll("prices", [
						{ field: "id", operator: "in", value: priceIds },
					])
				).map((price) => [price.id, price]),
			);
			const referencePrice = existing[0]
				? prices.get(existing[0].price_id)
				: undefined;
			const reference = referencePrice
				? {
						billing_interval: referencePrice.billing_interval,
						billing_interval_count: referencePrice.billing_interval_count,
					}
				: null;
			const problem = schedulePriceProblem(
				phase.items.map((item) => {
					const price = prices.get(item.price_id);
					return {
						price_id: addPrefix("prices", item.price_id),
						price: price
							? {
									id: price.id,
									type: price.type,
									active: price.active,
									archived_at: price.archived_at,
									billing_interval: price.billing_interval,
									billing_interval_count: price.billing_interval_count,
								}
							: null,
					};
				}),
				reference,
				new Set(existing.map((item) => item.price_id)),
			);
			if (problem) {
				return fail(row, { code: problem.code, message: problem.message });
			}

			const subscription = await findOne("subscriptions", [
				{ field: "id", value: subscriptionId },
			]);
			if (!subscription) {
				throw new Error(`Subscription ${subscriptionId} not found`);
			}
			try {
				await billingThresholds.refuseUnsupportedBilledPrices(
					subscription.currency,
					subscription.billing_threshold_amount_gte,
					phase.items.map((item) => prices.get(item.price_id)!),
				);
			} catch (error) {
				if (
					error instanceof ApiError &&
					error.errorCode === "BILLING_THRESHOLDS_NOT_SUPPORTED"
				) {
					return fail(row, { code: error.errorCode, message: error.message });
				}
				throw error;
			}

			const plan = planItemChanges(existing, phase, prices);
			const seatChecks = [
				...plan.reuse.map(({ item, quantity }) => ({ item, quantity })),
				...plan.drop.map((item) => ({ item, quantity: 0 })),
			];
			for (const { item, quantity } of seatChecks) {
				const assigned = await count("subscription_seats", [
					{ field: "subscription_item_id", value: item.id },
					{ field: "status", value: SeatStatus.ASSIGNED },
				]);
				if (assigned > quantity) {
					return fail(row, {
						code: "SEAT_QUANTITY_BELOW_ASSIGNED",
						message: `Quantity ${quantity} is below the ${assigned} seats assigned to subscription item '${addPrefix("subscription_items", item.id)}'; revoke seats with DELETE /subscription_items/:id/seats/:seatId or schedule a quantity of at least ${assigned}`,
					});
				}
			}

			const billsUsage = async (item: DbSubscriptionItem) => {
				const price = prices.get(item.price_id);
				if (item.meter_id || price?.type === "METERED") return true;
				return !!(await findOne("usage_records", [
					{ field: "subscription_item_id", value: item.id },
				]));
			};

			for (const { item, price, quantity } of plan.reuse) {
				if (price.id !== item.price_id && (await billsUsage(item))) {
					await create("subscription_items", {
						subscription_id: subscriptionId,
						price_id: item.price_id,
						meter_id: item.meter_id,
						quantity: item.quantity,
						metadata: item.metadata ?? {},
						ended_at: usageEndsAt,
						copied_from_item_id: item.id,
						...createTimestampPair(),
					});
				}
				await update("subscription_items", [{ field: "id", value: item.id }], {
					price_id: price.id,
					meter_id: price.meter_id ?? null,
					quantity,
				});
			}
			for (const { price, quantity } of plan.add) {
				await create("subscription_items", {
					subscription_id: subscriptionId,
					price_id: price.id,
					meter_id: price.meter_id ?? null,
					quantity,
					metadata: {},
					...createTimestampPair(),
				});
			}
			for (const item of plan.drop) {
				await endOrRemoveSubscriptionItem(item, usageEndsAt);
			}

			const endingDiscountIds =
				phases[row.applied_phases - 1]?.discount_ids ?? [];
			if (endingDiscountIds.length > 0 || phase.discount_ids.length > 0) {
				const stack = phaseDiscountStack(
					subscriptionDiscountIds(subscription),
					endingDiscountIds,
					phase.discount_ids,
				);
				await update(
					"subscriptions",
					[{ field: "id", value: subscriptionId }],
					{
						discount_id: stack[0] ?? null,
						additional_discount_ids: additionalDiscountIdsColumn(
							stack.slice(1),
						),
					},
				);
			}
			const cadence = prices.get(phase.items[0]!.price_id)!;
			const starts = schedulePhaseStarts(
				boundary,
				subscription.billing_cycle_anchor ?? boundary,
				{
					billing_interval: cadence.billing_interval,
					billing_interval_count: cadence.billing_interval_count,
				},
				phases.slice(row.applied_phases).map((entry) => entry.iterations),
				subscription.billing_time_zone,
			);
			const appliedAt = Math.floor(boundary.getTime() / 1000);
			const next = starts[1];
			// SAFETY: subscription_schedules.status is constrained to SubscriptionScheduleStatus enum values.
			const currentStatus = row.status as SubscriptionScheduleStatus;
			const settled = await settle(row, PHASE_APPLICABLE_SCHEDULE_STATUSES, {
				phases: phases.map((entry, index) =>
					index < row.applied_phases
						? entry
						: {
								...entry,
								start_at: Math.floor(
									starts[index - row.applied_phases]!.getTime() / 1000,
								),
								applied_at:
									index === row.applied_phases ? appliedAt : entry.applied_at,
							},
				),
				applied_phases: row.applied_phases + 1,
				next_phase_at: next ?? null,
				status: subscriptionScheduleLifecycle.transition(currentStatus, {
					type: "APPLY_PHASE",
					finalPhase: !next,
				}),
				completed_at: next ? null : boundary,
			});
			return {
				outcome: next ? "applied" : "completed",
				previous: subscriptionScheduleResponse(row),
				schedule: subscriptionScheduleResponse(settled),
				usageItems: [...heldItems],
			};
		},
	};
};
