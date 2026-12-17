import {
	column,
	defineTable,
	foreignKey,
	freezeWhen,
	index,
	nonNegative,
	unique,
} from "@senly/schema";
import { defineSchema } from "@senly/schema/engine";

export const customers = defineTable(
	"customers",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		email: column.string("email", { length: 320 }).notNull(),
		name: column.string("name", { length: 160 }).notNull(),
		phone: column.string("phone", { length: 32 }),
		createdAt: column.timestamptz("created_at").notNull().defaultNow(),
	},
	(table) => [unique("customers_email_key").on(table.email)],
);

export const subscriptions = defineTable(
	"subscriptions",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		customerId: column.uuid("customer_id").notNull(),
		plan: column.string("plan", { length: 64 }).notNull(),
		status: column
			.enum("status", ["trialing", "active", "paused", "canceled"] as const, {
				enumName: "subscription_status",
			})
			.notNull()
			.default("trialing"),
		currentPeriodEnd: column.timestamptz("current_period_end").notNull(),
		cancelAt: column.timestamptz("cancel_at"),
		createdAt: column.timestamptz("created_at").notNull().defaultNow(),
	},
	(table) => [
		foreignKey("subscriptions_customer_fk")
			.columns(table.customerId)
			.references((schema) => schema.customers!.id!)
			.onDelete("cascade"),
		index("subscriptions_customer_idx").on(table.customerId),
	],
);

export const invoices = defineTable(
	"invoices",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		customerId: column.uuid("customer_id").notNull(),
		subscriptionId: column.uuid("subscription_id"),
		number: column.string("number", { length: 32 }).notNull(),
		status: column
			.enum("status", ["draft", "open", "paid", "void"] as const, {
				enumName: "invoice_status",
			})
			.notNull()
			.default("draft"),
		amountDue: column
			.decimal("amount_due", { precision: 12, scale: 2 })
			.notNull(),
		currency: column.string("currency", { length: 3 }).notNull(),
		dueAt: column.timestamptz("due_at"),
		createdAt: column.timestamptz("created_at").notNull().defaultNow(),
	},
	(table) => [
		foreignKey("invoices_customer_fk")
			.columns(table.customerId)
			.references((schema) => schema.customers!.id!)
			.onDelete("restrict"),
		foreignKey("invoices_subscription_fk")
			.columns(table.subscriptionId)
			.references((schema) => schema.subscriptions!.id!)
			.onDelete("set_null"),
		unique("invoices_number_key").on(table.number),
		nonNegative("invoices_amount_due_non_negative", table.amountDue),
		index("invoices_due_idx").on(table.dueAt),
		freezeWhen(table.status, ["paid", "void"]),
	],
);

export const schema = defineSchema({
	tables: { customers, subscriptions, invoices },
});
