import { column, defineTable, foreignKey, index, unique } from "@senly/schema";

/**
 * Plugin-owned bridge table linking an auth subject to a Senly customer.
 * Core tables are never extended; the bridge holds the relationship.
 *
 * `customer_id` carries a real foreign key into `customers.id`: both sides
 * are Senly-visible, so referential integrity belongs in the database — an
 * orphaned link would silently break session→customer resolution. It is
 * declared through the deferred resolver so the compiler binds it against
 * the core table during composition (the bridge compiles inside the same
 * `buildSchema` call as core tables via the schema-bridge).
 */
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
		// Reverse lookup (`findLinksByCustomer`) and the MySQL FK-index rule.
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
