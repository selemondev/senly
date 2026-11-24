import {
	and,
	column,
	defineTable,
	foreignKey,
	index,
	unique,
} from "@senly/schema";
import type { ColumnIR, TableIR } from "@senly/schema/engine";
import { buildSchema } from "@senly/schema/engine";

import { SENLY_TABLES_VERSION } from "@/core/db/schema";
import { resolveSenlyTablesAtVersion } from "@/core/schema-registry";

const paymentMethodsBefore = defineTable(
	"payment_methods",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		customerId: column.uuid("customer_id"),
		paymentProvider: column
			.string("payment_provider", { length: 50 })
			.notNull(),
		phoneNumber: column.string("phone_number", { length: 20 }).notNull(),
		isDefault: column.boolean("is_default").default(false).notNull(),
		lastUsedAt: column.timestamptz("last_used_at"),
		metadata: column.json("metadata"),
		deleted: column.boolean("deleted").default(false).notNull(),
		deletedAt: column.timestamptz("deleted_at"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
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

const before = defineTable("before", {
	phoneNumber: column.string("phone_number", { length: 20 }).notNull(),
	masked: column
		.boolean("payer_phone_number_is_masked")
		.default(false)
		.notNull(),
}).columns;

const withColumns = (
	builder: { $ir(): TableIR },
	replaced: Record<string, ColumnIR>,
): TableIR => {
	const table = builder.$ir();
	return {
		...table,
		columns: Object.fromEntries(
			Object.entries(table.columns).map(([key, column]) => [
				key,
				replaced[column.name] ?? column,
			]),
		),
	};
};

const current = resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables;

const builderOf = (key: string): { $ir(): TableIR } => {
	const table = current[key];
	if (table === undefined || !("$ir" in table)) {
		throw new Error(`No table builder named ${key}`);
	}
	return table;
};

export const schemaBeforePayerIdentifiers = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: {
		...current,
		paymentMethodSchema: paymentMethodsBefore,
		payoutSchema: withColumns(builderOf("payoutSchema"), {
			recipient_identifier: before.phoneNumber,
		}),
		paymentReceiptSchema: withColumns(builderOf("paymentReceiptSchema"), {
			payer_is_masked: before.masked,
		}),
	},
	plugins: [],
});
