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
	const unsettledUsageStart = async (
		customerId: string,
		meterId: string,
	): Promise<Date | null> => {
		const subscriptions = await findMany(
			"subscriptions",
			[{ field: "customer_id", value: customerId }],
			{ limit: 1000 },
		);
		const items =
			subscriptions.length === 0
				? []
				: await findMany(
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
		const billing = new Set(
			items
				.filter(
					(item) =>
						(item.meter_id ?? priceMeter.get(item.price_id)) === meterId,
				)
				.map((item) => item.subscription_id),
		);
		const starts = subscriptions
			.filter((subscription) => billing.has(subscription.id))
			.map((subscription) => openUsageBoundary(subscription).getTime());
		if (starts.length > 0) return new Date(Math.max(...starts));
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
	/** Credits left after usage that no invoice has consumed yet; read-only against stored balances. */
	return async (
		meter: DbMeter,
		customerId: string,
		stored: number,
	): Promise<number> => {
		if (stored <= 0) return 0;
		const from = await unsettledUsageStart(customerId, meter.id);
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
