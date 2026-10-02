import { column, defineTable, foreignKey, index, unique } from "@senly/schema";

/** Plugin-owned bridge table; `customer_id` is a real FK because an orphaned link breaks session-to-customer lookup. */
export const customerAuthLinksSchema = defineTable(
	"customer_auth_links",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		authProvider: column.string("auth_provider", { length: 64 }).notNull(),
		authSubjectId: column.string("auth_subject_id", { length: 255 }).notNull(),
		customerId: column.uuid("customer_id").notNull(),
		organizationId: column.string("organization_id", { length: 255 }),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		customerAuthLinkSubjectIdxUnique: unique("customer_auth_link_subject_idx")
			.on(table.authProvider, table.authSubjectId)
			.when(table.authProvider.isNotNull()),
		// Serves `findLinksByCustomer` and MySQL's rule that foreign keys need an index.
		customerAuthLinkCustomerIdxIndex: index(
			"customer_auth_link_customer_idx",
		).on(table.customerId),
		customerAuthLinkCustomerIdFkForeignKey: foreignKey(
			"customer_auth_links_customer_id_fk",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
	}),
);

export const betterAuthTables = {
	customerAuthLinks: customerAuthLinksSchema,
};
