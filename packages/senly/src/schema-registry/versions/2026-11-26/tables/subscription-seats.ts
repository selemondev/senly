import {
	and,
	column,
	defineTable,
	foreignKey,
	index,
	requiredWhen,
	unique,
} from "@senly/schema";

export const subscriptionSeatSchema = defineTable(
	"subscription_seats",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		subscriptionItemId: column.uuid("subscription_item_id").notNull(),
		externalSeatId: column
			.string("external_seat_id", { length: 255 })
			.notNull(),
		customerId: column.uuid("customer_id"),
		status: column
			.enum("status", ["ASSIGNED", "REVOKED"] as const, {
				enumName: "seat_status",
			})
			.default("ASSIGNED")
			.notNull(),
		assignedAt: column.timestamptz("assigned_at").defaultNow().notNull(),
		revokedAt: column.timestamptz("revoked_at"),
		metadata: column.json("metadata"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		subscriptionSeatsItemStatusIdxIndex: index(
			"subscription_seats_item_status_idx",
		).on(table.subscriptionItemId, table.status),
		subscriptionSeatsAssignedIdxUnique: unique(
			"subscription_seats_assigned_idx",
		)
			.on(table.subscriptionItemId, table.externalSeatId)
			.when(table.status.eq("ASSIGNED")),
		subscriptionSeatsAssignedCustomerIdxUnique: unique(
			"subscription_seats_assigned_customer_idx",
		)
			.on(table.subscriptionItemId, table.customerId)
			.when(and(table.status.eq("ASSIGNED"), table.customerId.isNotNull())),
		subscriptionSeatsCustomerIdxIndex: index(
			"subscription_seats_customer_idx",
		).on(table.customerId),
		subscriptionSeatsRevokedAtCheck: requiredWhen(
			"subscription_seats_revoked_at_check",
			{ when: table.status.eq("REVOKED"), require: table.revokedAt },
		),
		subscriptionSeatsSubscriptionItemIdSubscriptionItemsIdFk0ForeignKey:
			foreignKey("subscription_seats_subscription_item_id_fk")
				.columns(table.subscriptionItemId)
				.references((schema) => schema.subscriptionItemSchema!.id!)
				.onDelete("cascade"),
		subscriptionSeatsCustomerIdCustomersIdFk1ForeignKey: foreignKey(
			"subscription_seats_customer_id_customers_id_fk_1",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
	}),
);
