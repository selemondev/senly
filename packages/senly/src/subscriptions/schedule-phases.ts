import * as z from "zod";

import { priceAvailability } from "@/core/prices/availability";

import { nextBillingPeriodEnd } from "./billing-period";

/** The phase record stored in `subscription_schedules.phases`; price ids are unprefixed. */
export const storedSchedulePhaseSchema = z.object({
	start_at: z.number().int(),
	iterations: z.number().int().min(1).nullable(),
	items: z.array(
		z.object({ price_id: z.string(), quantity: z.number().int().min(1) }),
	),
	discount_ids: z.array(z.string()).default([]),
	applied_at: z.number().int().nullable(),
});

export const storedSchedulePhasesSchema = z.array(storedSchedulePhaseSchema);

export type StoredSchedulePhase = z.infer<typeof storedSchedulePhaseSchema>;

type BillingCadence = {
	billing_interval: string | null;
	billing_interval_count: number | null;
};

type SchedulablePrice = BillingCadence & {
	id: string;
	type: string;
	active: boolean;
	archived_at: Date | number | null;
};

export type SchedulePriceProblem = {
	code:
		| "PRICE_NOT_FOUND"
		| "PRICE_NOT_ACTIVE"
		| "PRICE_NOT_RECURRING"
		| "PRICE_BILLING_INTERVAL_MISMATCH";
	message: string;
	status: 400 | 404;
};

/** The first reason a phase's prices cannot replace items billed on `current`'s cadence, or null. */
export const schedulePriceProblem = (
	requested: { price_id: string; price: SchedulablePrice | null }[],
	current: BillingCadence | null,
	billedPriceIds: ReadonlySet<string>,
): SchedulePriceProblem | null => {
	for (const { price_id, price } of requested) {
		if (!price) {
			return {
				code: "PRICE_NOT_FOUND",
				message: `Price '${price_id}' not found`,
				status: 404,
			};
		}
		const availability = priceAvailability(price);
		if (
			availability === "inactive" ||
			(availability === "archived" && !billedPriceIds.has(price.id))
		) {
			return {
				code: "PRICE_NOT_ACTIVE",
				message: `Price '${price_id}' is not active`,
				status: 400,
			};
		}
		if (
			(price.type !== "RECURRING" && price.type !== "METERED") ||
			!price.billing_interval
		) {
			return {
				code: "PRICE_NOT_RECURRING",
				message: `Price '${price_id}' has no recurring billing cadence`,
				status: 400,
			};
		}
		if (
			current &&
			(price.billing_interval !== current.billing_interval ||
				(price.billing_interval_count ?? 1) !==
					(current.billing_interval_count ?? 1))
		) {
			return {
				code: "PRICE_BILLING_INTERVAL_MISMATCH",
				message: `Price '${price_id}' bills on a different interval than the subscription; scheduled items keep the subscription's billing interval`,
				status: 400,
			};
		}
	}
	return null;
};

/** Each phase's start: the first at `firstStart`, each later one `iterations` billing periods after the one before. */
export const schedulePhaseStarts = (
	firstStart: Date,
	anchor: Date,
	cadence: BillingCadence,
	iterations: (number | null)[],
	zone: string,
): Date[] => {
	const starts = [firstStart];
	for (const count of iterations.slice(0, -1)) {
		let end = starts.at(-1)!;
		for (let period = 0; period < (count ?? 1); period++) {
			end = nextBillingPeriodEnd(
				anchor,
				end,
				cadence.billing_interval,
				cadence.billing_interval_count ?? 1,
				zone,
			);
		}
		starts.push(end);
	}
	return starts;
};

export const phaseDiscountStack = (
	stack: readonly string[],
	ending: readonly string[],
	starting: readonly string[],
): string[] => [
	...stack.filter((discountId) => !ending.includes(discountId)),
	...starting,
];
