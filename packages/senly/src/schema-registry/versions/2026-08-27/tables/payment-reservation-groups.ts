import { column, defineTable } from "@senly/schema";

export const paymentReservationGroupSchema = defineTable(
	"payment_reservation_groups",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().notNull().unique(),
		provider: column.string("provider", { length: 64 }).primaryKey(),
		network: column.string("network", { length: 64 }).primaryKey(),
		account: column.string("account", { length: 128 }).primaryKey(),
		assetId: column.string("asset_id", { length: 128 }).primaryKey(),
		stepAmount: column
			.decimal("step_amount", { precision: 38, scale: 0 })
			.primaryKey(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
);
