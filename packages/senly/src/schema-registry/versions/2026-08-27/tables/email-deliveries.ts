import { column, defineTable, foreignKey, index } from "@senly/schema";

export const emailDeliverySchema = defineTable(
	"email_deliveries",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		customerId: column.uuid("customer_id").notNull(),
		type: column.string("type", { length: 64 }).notNull(),
		recipient: column.string("recipient", { length: 320 }).notNull(),
		provider: column.string("provider", { length: 64 }),
		providerMessageId: column.string("provider_message_id", { length: 255 }),
		status: column
			.enum("status", ["sent", "failed", "held"] as const, {
				enumName: "email_delivery_status",
			})
			.notNull(),
		error: column.text("error"),
		testClockId: column.uuid("test_clock_id"),
		data: column.json("data"),
		clockTime: column.timestamptz("clock_time"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		emailDeliveriesCustomerIdx: index("email_deliveries_customer_idx").on(
			table.customerId,
			table.createdAt,
		),
		emailDeliveriesTestClockIdx: index("email_deliveries_test_clock_idx").on(
			table.testClockId,
			table.createdAt,
		),
		emailDeliveriesTestClockFk: foreignKey("email_deliveries_test_clock_fk")
			.columns(table.testClockId)
			.references((schema) => schema.testClockSchema!.id!)
			.onDelete("restrict"),
		emailDeliveriesCustomerFk: foreignKey("email_deliveries_customer_fk")
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
	}),
);
