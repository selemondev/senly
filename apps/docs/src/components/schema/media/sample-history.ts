// Earlier and later versions of the sample schema, for the migrate transcripts. Each differs from
// `sample-schema.ts` only where noted; the transcripts diff them with the real engine.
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

import { customers, invoices, subscriptions } from "./sample-schema";

/** Before `paused` and `cancel_at`. */
const subscriptionsBeforePause = defineTable(
	"subscriptions",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		customerId: column.uuid("customer_id").notNull(),
		plan: column.string("plan", { length: 64 }).notNull(),
		status: column
			.enum("status", ["trialing", "active", "canceled"] as const, {
				enumName: "subscription_status",
			})
			.notNull()
			.default("trialing"),
		currentPeriodEnd: column.timestamptz("current_period_end").notNull(),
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

/** Before `due_at` and its index. */
const invoicesBeforeDueDates = defineTable(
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
		freezeWhen(table.status, ["paid", "void"]),
	],
);

/** Without `phone`. */
const customersWithoutPhone = defineTable(
	"customers",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		email: column.string("email", { length: 320 }).notNull(),
		name: column.string("name", { length: 160 }).notNull(),
		createdAt: column.timestamptz("created_at").notNull().defaultNow(),
	},
	(table) => [unique("customers_email_key").on(table.email)],
);

/** An app's first release: no invoices, no `paused` subscriptions. */
export const firstRelease = defineSchema({
	tables: { customers, subscriptions: subscriptionsBeforePause },
});

/** The release before invoice due dates. */
export const beforeDueDates = defineSchema({
	tables: { customers, subscriptions, invoices: invoicesBeforeDueDates },
});

/** The next edit: `phone` removed from customers. */
export const withoutPhone = defineSchema({
	tables: { customers: customersWithoutPhone, subscriptions, invoices },
});
