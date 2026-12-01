import type { AdapterOperations } from "@/core/db/hooks";
import type { DbMeter, DbSubscription } from "@/core/types/db/schema/db";

const UNSETTLED_USAGE_END = new Date("9999-12-31T00:00:00.000Z");

export interface LiveMeterCreditDeps {
	ops: Pick<AdapterOperations, "findMany">;
	measuredMeterUsage: (
		meter: DbMeter,
		customerId: string,
		periodStart: Date,
		periodEnd: Date,
	) => Promise<number>;
	openUsageBoundary: (subscription: DbSubscription) => Date;
}

export const createLiveMeterCredits = ({
	ops: { findMany },
	measuredMeterUsage,
	openUsageBoundary,
}: LiveMeterCreditDeps) => {
	const billedUsageStarts = async (
		customerId: string,
	): Promise<Map<string, number>> => {
		const subscriptions = await findMany(
			"subscriptions",
			[{ field: "customer_id", value: customerId }],
			{ limit: 1000 },
		);
		if (subscriptions.length === 0) return new Map();
		const items = await findMany(
			"subscription_items",
			[
				{
					field: "subscription_id",
					value: subscriptions.map((subscription) => subscription.id),
					operator: "in",
				},
			],
			{ limit: 1000 },
		);
		const priceIds = [
			...new Set(
				items.flatMap((item) => (item.meter_id ? [] : [item.price_id])),
			),
		];
		const priceMeter = new Map(
			(priceIds.length === 0
				? []
				: await findMany(
						"prices",
						[{ field: "id", value: priceIds, operator: "in" }],
						{ limit: priceIds.length },
					)
			).map((price) => [price.id, price.meter_id]),
		);
		const subscriptionById = new Map(
			subscriptions.map((subscription) => [subscription.id, subscription]),
		);
		const starts = new Map<string, number>();
		for (const item of items) {
			const meterId = item.meter_id ?? priceMeter.get(item.price_id);
			const subscription = subscriptionById.get(item.subscription_id);
			if (!meterId || !subscription) continue;
			const start = openUsageBoundary(subscription).getTime();
			starts.set(meterId, Math.max(starts.get(meterId) ?? start, start));
		}
		return starts;
	};

	const firstGrantAt = async (
		customerId: string,
		meterId: string,
	): Promise<Date | null> => {
		const [firstGrant] = await findMany(
			"customer_meter_credits",
			[
				{ field: "customer_id", value: customerId },
				{ field: "meter_id", value: meterId },
			],
			{ limit: 1, sortBy: { field: "created_at", direction: "asc" } },
		);
		return firstGrant?.created_at ?? null;
	};

	/** Credits left after usage that no invoice has consumed yet; read-only against stored balances. One reader per customer reads their subscriptions once for every meter. */
	return (customerId: string) => {
		let billed: Promise<Map<string, number>> | undefined;
		return async (meter: DbMeter, stored: number): Promise<number> => {
			if (stored <= 0) return 0;
			billed ??= billedUsageStarts(customerId);
			const start = (await billed).get(meter.id);
			const from =
				start === undefined
					? await firstGrantAt(customerId, meter.id)
					: new Date(start);
			if (!from) return stored;
			const unsettled = await measuredMeterUsage(
				meter,
				customerId,
				from,
				UNSETTLED_USAGE_END,
			);
			return Math.max(0, stored - unsettled);
		};
	};
};
