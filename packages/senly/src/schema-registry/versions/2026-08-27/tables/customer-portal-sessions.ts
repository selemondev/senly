import { column, defineTable, foreignKey, index } from "@senly/schema";

export const customerPortalSessionSchema = defineTable(
	"customer_portal_sessions",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		customerId: column.uuid("customer_id").notNull(),
		expiresAt: column.timestamptz("expires_at").notNull(),
		revokedAt: column.timestamptz("revoked_at"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		customerPortalSessionsCustomerIdxIndex: index(
			"customer_portal_sessions_customer_idx",
		).on(table.customerId, table.createdAt),
		customerPortalSessionsCustomerIdCustomersIdFk0ForeignKey: foreignKey(
			"customer_portal_sessions_customer_id_customers_id_fk_0",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
	}),
);
