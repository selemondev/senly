/**
 * Version snapshot: 2026-08-27
 * Table: payment_methods
 *
 * Source of truth for `paymentMethodSchema` at the pre-production 2026-08-27 baseline.
 */
import {
	and,
	column,
	defineTable,
	foreignKey,
	index,
	unique,
} from "@senly/schema";

export const paymentMethodSchema = defineTable(
	"payment_methods",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		customerId: column.uuid("customer_id"),
		paymentProvider: column
			.enum("payment_provider", ["DARAJA"] as const, {
				enumName: "provider_type",
			})
			.default("DARAJA")
			.notNull(),
		phoneNumber: column.string("phone_number", { length: 20 }).notNull(),
		isDefault: column.boolean("is_default").default(false).notNull(),
		lastUsedAt: column.timestamptz("last_used_at"),
		metadata: column.json("metadata"),
		deleted: column.boolean("deleted").default(false).notNull(),
		deletedAt: column.timestamptz("deleted_at"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column.timestamptz("updated_at").notNull().runtimeOnUpdateNow(),
	},
	(table) => ({
		paymentMethodCustomerActiveIdxIndex: index(
			"payment_method_customer_active_idx",
		).on(table.customerId, table.deleted),
		paymentMethodCustomerDefaultIdxIndex: index(
			"payment_method_customer_default_idx",
		).on(table.customerId, table.isDefault, table.deleted),
		paymentMethodCustomerPhoneIdxUnique: unique(
			"payment_method_customer_phone_idx",
		)
			.on(table.customerId, table.phoneNumber)
			.when(table.deleted.eq(false)),
		paymentMethodSingleDefaultIdxUnique: unique(
			"payment_method_single_default_idx",
		)
			.on(table.customerId)
			.when(and(table.isDefault.eq(true), table.deleted.eq(false))),
		paymentMethodsCustomerIdCustomersIdFk0ForeignKey: foreignKey(
			"payment_methods_customer_id_customers_id_fk_0",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
	}),
);
