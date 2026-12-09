import type { CustomerRow } from "../read";
import {
	rowToCustomerSummary,
	toDeliverySummary,
	withSnapshots,
} from "../read";
import { clockSubscriptions } from "../read-clock-schedule";
import type { RelatedKey } from "./contract";
import { hydrate, ownedBy } from "./read-shared";
import type { RelationDef } from "./read-shared";

const deliveries: RelationDef<"webhooks.deliveries" | "events.deliveries"> = {
	model: "webhook_deliveries",
	scope: ownedBy("endpoint_id"),
	columns: {
		created: "created_at",
		status: "status",
		attempts: "attempts",
		responseTime: "response_time_ms",
	},
	search: ["url", "error"],
	filters: { status: "status" },
	rows: async (ctx, raw) =>
		(
			await hydrate(raw, "whd_", (id) =>
				ctx.internalAdapter.findWebhookDeliveryById(id),
			)
		).map(toDeliverySummary),
};

export const DELIVERY_RELATIONS = {
	"webhooks.deliveries": deliveries,
	"events.deliveries": { ...deliveries, scope: ownedBy("event_id") },
	"test-clocks.customers": {
		model: "customers",
		scope: (_ctx, parentId) =>
			Promise.resolve([
				{ field: "test_clock_id", value: parentId },
				{ field: "deleted", value: false },
			]),
		columns: { created: "created_at" },
		search: ["email", "first_name", "last_name", "phone_number", "external_id"],
		filters: {},
		rows: (ctx, raw) => {
			// SAFETY: `test-clocks.customers` queries `customers`, whose rows conform to `CustomerRow`.
			const customers = raw as CustomerRow[];
			return withSnapshots(ctx, customers.map(rowToCustomerSummary));
		},
	},
	"test-clocks.subscriptions": {
		model: "subscriptions",
		scope: ownedBy("test_clock_id"),
		columns: {
			created: "created_at",
			periodEnd: "current_period_end",
			status: "status",
		},
		search: [],
		filters: { status: "status" },
		rows: (_ctx, raw) => Promise.resolve(clockSubscriptions(raw)),
	},
} satisfies {
	[
		K in Extract<
			RelatedKey,
			`webhooks.${string}` | `events.${string}` | `test-clocks.${string}`
		>
	]: RelationDef<K>;
};
