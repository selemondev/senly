import {
	column,
	defineTable,
	foreignKey,
	index,
	nonNegative,
} from "@senly/schema";

export const paymentIntentProgressSchema = defineTable(
	"payment_intent_progress",
	{
		paymentIntentId: column.uuid("payment_intent_id").primaryKey(),
		latestAttemptId: column.uuid("latest_attempt_id"),
		amountReceived: column.bigint("amount_received").default(0n).notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		paymentIntentProgressAmountReceivedCheck: nonNegative(
			"payment_intent_progress_amount_received_check",
			table.amountReceived,
		),
		paymentIntentProgressLatestAttemptIdx: index(
			"payment_intent_progress_latest_attempt_idx",
		).on(table.latestAttemptId),
		paymentIntentProgressPaymentIntentFk: foreignKey(
			"payment_intent_progress_payment_intent_fk",
		)
			.columns(table.paymentIntentId)
			.references((schema) => schema.paymentIntentSchema!.id!)
			.onDelete("restrict"),
		paymentIntentProgressLatestAttemptFk: foreignKey(
			"payment_intent_progress_latest_attempt_fk",
		)
			.columns(table.latestAttemptId)
			.references((schema) => schema.paymentAttemptSchema!.id!)
			.onDelete("restrict"),
	}),
);
