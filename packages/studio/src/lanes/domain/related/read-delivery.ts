import type { CustomerRow } from "../read";
import {
	HELD_EMAIL_ID_PREFIX,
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

type HeldEmailRow = {
	id: string;
	type: string;
	recipient: string;
	data: Record<string, unknown> | null;
	clock_time: Date | null;
	created_at: Date;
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
		rows: (ctx, raw) =>
			withSnapshots(ctx, (raw as CustomerRow[]).map(rowToCustomerSummary)),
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
		rows: (_ctx, raw) =>
			Promise.resolve(
				clockSubscriptions(
					raw as unknown as Parameters<typeof clockSubscriptions>[0],
				),
			),
	},
	"test-clocks.held-emails": {
		model: "email_deliveries",
		scope: (_ctx, parentId) =>
			Promise.resolve([
				{ field: "test_clock_id", value: parentId },
				{ field: "status", value: "held" },
			]),
		columns: { clockTime: "clock_time", type: "type" },
		search: ["type", "recipient"],
		filters: {},
		rows: (_ctx, raw) =>
			Promise.resolve(
				(raw as unknown as HeldEmailRow[]).map((row) => ({
					id: `${HELD_EMAIL_ID_PREFIX}${row.id}`,
					type: row.type,
					recipient: row.recipient,
					data: row.data ?? {},
					clockTime: (row.clock_time ?? row.created_at).toISOString(),
				})),
			),
	},
} satisfies {
	[
		K in Extract<
			RelatedKey,
			`webhooks.${string}` | `events.${string}` | `test-clocks.${string}`
		>
	]: RelationDef<K>;
};
