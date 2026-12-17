import {
	column,
	definePlugin,
	foreignKey,
	immutable,
	index,
	nonNegative,
	positive,
} from "@senly/schema";
import { defineSchema } from "@senly/schema/engine";

import { customers, invoices, subscriptions } from "./sample-schema";

export const creditNotes = definePlugin({
	name: "credit_notes",
	tables: (schema) => ({
		creditNotes: schema.table(
			"credit_notes",
			{
				id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
				invoiceId: column.uuid("invoice_id").notNull(),
				reason: column
					.enum(
						"reason",
						["duplicate", "fraudulent", "requested_by_customer"] as const,
						{ enumName: "credit_note_reason" },
					)
					.notNull(),
				amount: column.decimal("amount", { precision: 12, scale: 2 }).notNull(),
				issuedAt: column.timestamptz("issued_at").notNull().defaultNow(),
			},
			(table) => [
				foreignKey("credit_notes_invoice_fk")
					.columns(table.invoiceId)
					.references((tables) => tables.invoices!.id!)
					.onDelete("restrict"),
				nonNegative("credit_notes_amount_non_negative", table.amount),
				index("credit_notes_invoice_idx").on(table.invoiceId),
				immutable(),
			],
		),
		creditNoteLines: schema.table(
			"credit_note_lines",
			{
				id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
				creditNoteId: column.uuid("credit_note_id").notNull(),
				description: column.string("description", { length: 200 }).notNull(),
				quantity: column.integer("quantity").notNull().default(1),
				amount: column.decimal("amount", { precision: 12, scale: 2 }).notNull(),
			},
			(table) => [
				foreignKey("credit_note_lines_credit_note_fk")
					.columns(table.creditNoteId)
					.references((tables) => tables.creditNotes!.id!)
					.onDelete("cascade"),
				positive("credit_note_lines_quantity_positive", table.quantity),
				index("credit_note_lines_credit_note_idx").on(table.creditNoteId),
			],
		),
	}),
});

export const schema = defineSchema({
	tables: { customers, subscriptions, invoices },
	plugins: [creditNotes],
});
