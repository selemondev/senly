import { check, column, defineTable } from "@senly/schema";

export const providerNetworkHealthSchema = defineTable(
	"provider_network_health",
	{
		provider: column.string("provider", { length: 64 }).primaryKey(),
		network: column.string("network", { length: 64 }).primaryKey(),
		status: column.string("status", { length: 16 }).notNull(),
		code: column.string("code", { length: 128 }),
		holdSettlement: column.boolean("hold_settlement").default(false).notNull(),
		checkedAt: column.timestamptz("checked_at").notNull(),
		healthySince: column.timestamptz("healthy_since"),
		outageStartedAt: column.timestamptz("outage_started_at"),
		updatedAt: column.timestamptz("updated_at").defaultNow().notNull(),
	},
	(table) => ({
		providerNetworkHealthStatusCheck: check(
			"provider_network_health_status_check",
			table.status.in(["healthy", "unhealthy"]),
		),
	}),
);
