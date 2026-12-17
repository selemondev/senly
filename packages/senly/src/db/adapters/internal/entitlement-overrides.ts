import { realClock } from "@/core/context/clock";
import type { AdapterOperations } from "@/core/db/hooks";
import { addPrefix } from "@/core/db/utils";
import type { EntitlementOverrideResponse } from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";
import type { DbEntitlementOverride } from "@/core/types/db/schema/db";

type EntitlementOverrideMethodKeys =
	| "findEntitlementOverride"
	| "listEntitlementOverridesBySubscription"
	| "findEntitlementOverridesByCustomer"
	| "createEntitlementOverride"
	| "updateEntitlementOverrideLimit"
	| "deleteEntitlementOverride";

export const entitlementOverrideResponse = (
	row: DbEntitlementOverride,
): EntitlementOverrideResponse => ({
	id: addPrefix("entitlement_overrides", row.id),
	object: "entitlement_override",
	subscription_id: addPrefix("subscriptions", row.subscription_id),
	customer_id: addPrefix("customers", row.customer_id),
	key: row.entitlement_key,
	limit: row.limit_value,
	created_at: Math.floor(row.created_at.getTime() / 1000),
	updated_at: Math.floor(row.updated_at.getTime() / 1000),
});

const byKey = (a: DbEntitlementOverride, b: DbEntitlementOverride) =>
	a.entitlement_key < b.entitlement_key
		? -1
		: a.entitlement_key > b.entitlement_key
			? 1
			: 0;

export const createEntitlementOverrideMethods = (
	ops: Pick<
		AdapterOperations,
		"create" | "findAll" | "findOne" | "findMany" | "update" | "remove"
	>,
): Pick<InternalAdapter, EntitlementOverrideMethodKeys> => {
	const { create, findAll, findOne, findMany, update, remove } = ops;

	return {
		findEntitlementOverride: async (subscriptionId, key) => {
			const row = await findOne("entitlement_overrides", [
				{ field: "subscription_id", value: subscriptionId },
				{ field: "entitlement_key", value: key },
			]);
			return row ? entitlementOverrideResponse(row) : null;
		},

		listEntitlementOverridesBySubscription: async (subscriptionId) => {
			const rows = await findMany("entitlement_overrides", [
				{ field: "subscription_id", value: subscriptionId },
			]);
			return [...rows].sort(byKey).map(entitlementOverrideResponse);
		},

		findEntitlementOverridesByCustomer: async (customerId) => {
			const rows = await findAll("entitlement_overrides", [
				{ field: "customer_id", value: customerId },
			]);
			return [...rows].sort(byKey).map(entitlementOverrideResponse);
		},

		createEntitlementOverride: async (input) => {
			const stamp = realClock.now();
			const row = await create("entitlement_overrides", {
				subscription_id: input.subscription_id,
				customer_id: input.customer_id,
				entitlement_key: input.key,
				limit_value: input.limit,
				created_at: stamp,
				updated_at: stamp,
			});
			return entitlementOverrideResponse(row);
		},

		updateEntitlementOverrideLimit: async (overrideId, limit) => {
			const row = await update(
				"entitlement_overrides",
				[{ field: "id", value: overrideId }],
				{ limit_value: limit, updated_at: realClock.now() },
			);
			return row ? entitlementOverrideResponse(row) : null;
		},

		deleteEntitlementOverride: async (overrideId) => {
			const existing = await findOne("entitlement_overrides", [
				{ field: "id", value: overrideId },
			]);
			if (!existing) return false;
			await remove("entitlement_overrides", [
				{ field: "id", value: overrideId },
			]);
			return true;
		},
	};
};
