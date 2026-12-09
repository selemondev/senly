import { column, defineTable, immutable, index, unique } from "@senly/schema";
import { buildSchema } from "@senly/schema/engine";

const renamed = Boolean(process.env.SENLY_FIXTURE_RENAMED);
const customersName = renamed ? "clients" : "customers";

const baseCustomerColumns = {
	id: column.uuid("id").primaryKey(),
	email: column.string("email", { length: 255 }).notNull(),
	name: column.text("name"),
	createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	status: column
		.enumOf(
			"status",
			{ active: "active", archived: "archived" },
			{ enumName: "customer_status" },
		)
		.default("archived")
		.notNull(),
};

const customerColumns = renamed
	? { ...baseCustomerColumns, phone: column.text("phone") }
	: baseCustomerColumns;

const customers = defineTable(customersName, customerColumns, (table) => ({
	emailUnique: unique(`${customersName}_email_unique`).on(table.email),
}));

const ledgerEntries = defineTable(
	"ledger_entries",
	{
		id: column.uuid("id").primaryKey(),
		customerId: column.uuid("customer_id").notNull(),
		amount: column.integer("amount").notNull(),
	},
	(table) => ({
		customerIdx: index("ledger_entries_customer_idx").on(table.customerId),
		guard: immutable(),
	}),
);

export const schema = buildSchema({ tables: { customers, ledgerEntries } });
