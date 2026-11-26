import {
	check,
	column,
	defineTable,
	foreignKey,
	freezeWhen,
	index,
	nonNegativeWhenPresent,
	positive,
	requiredWhen,
	unique,
} from "@senly/schema";

export const payoutSchema = defineTable(
	"payouts",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		customerId: column.uuid("customer_id").notNull(),
		amount: column.bigint("amount").notNull(),
		fromBalance: column.boolean("from_balance").default(false).notNull(),
		currency: column.string("currency", { length: 3 }).notNull(),
		status: column
			.enum(
				"status",
				["PENDING", "PROCESSING", "SUCCEEDED", "FAILED", "CANCELED"] as const,
				{ enumName: "payout_status" },
			)
			.default("PENDING")
			.notNull(),
		provider: column.string("provider", { length: 50 }).notNull(),
		recipientIdentifier: column
			.string("recipient_identifier", { length: 20 })
			.notNull(),
		receiverPartyPublicName: column.string("receiver_party_public_name", {
			length: 255,
		}),
		originatorConversationId: column
			.string("originator_conversation_id", { length: 100 })
			.notNull(),
		conversationId: column.string("conversation_id", { length: 100 }),
		providerReference: column.string("provider_reference", { length: 255 }),
		sendStatus: column
			.enum(
				"send_status",
				[
					"not_sent",
					"sent",
					"outcome_unknown",
					"answered",
					"exhausted",
				] as const,
				{ enumName: "provider_request_status" },
			)
			.default("not_sent")
			.notNull(),
		sentAt: column.timestamptz("sent_at"),
		fee: column.bigint("fee"),
		providerMetadata: column.json("provider_metadata"),
		idempotencyKey: column.string("idempotency_key", { length: 255 }),
		lastError: column.json("last_error"),
		description: column.text("description"),
		metadata: column.json("metadata"),
		succeededAt: column.timestamptz("succeeded_at"),
		failedAt: column.timestamptz("failed_at"),
		canceledAt: column.timestamptz("canceled_at"),
		testClockId: column.uuid("test_clock_id"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		payoutsCurrencyCheck: check(
			"payouts_currency_check",
			table.currency.matches("^[A-Z]{3}$"),
		),
		payoutsCustomerIdxIndex: index("payouts_customer_idx").on(
			table.customerId,
			table.createdAt,
		),
		payoutsStatusIdxIndex: index("payouts_status_idx").on(
			table.status,
			table.createdAt,
		),
		payoutsIdempotencyKeyIdxUnique: unique("payouts_idempotency_key_idx")
			.on(table.idempotencyKey)
			.when(table.idempotencyKey.isNotNull()),
		payoutsOriginatorConversationIdxUnique: unique(
			"payouts_originator_conversation_idx",
		).on(table.originatorConversationId),
		payoutsProviderReferenceIdxUnique: unique("payouts_provider_reference_idx")
			.on(table.providerReference)
			.when(table.providerReference.isNotNull()),
		payoutsAmountCheck: positive("payouts_amount_check", table.amount),
		payoutsFeeCheck: nonNegativeWhenPresent("payouts_fee_check", table.fee),
		payoutsSucceededAtCheck: requiredWhen("payouts_succeeded_at_check", {
			when: table.status.eq("SUCCEEDED"),
			require: table.succeededAt,
		}),
		payoutsFailedAtCheck: requiredWhen("payouts_failed_at_check", {
			when: table.status.eq("FAILED"),
			require: table.failedAt,
		}),
		payoutsCanceledAtCheck: requiredWhen("payouts_canceled_at_check", {
			when: table.status.eq("CANCELED"),
			require: table.canceledAt,
		}),
		payoutsCustomerIdCustomersIdFk0ForeignKey: foreignKey(
			"payouts_customer_id_customers_id_fk_0",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
		payoutsSucceededFreeze: freezeWhen(table.status, ["SUCCEEDED"]),
		payoutsTestClockIdxIndex: index("payouts_test_clock_idx").on(
			table.testClockId,
		),
		payoutsTestClockIdTestClocksIdFk0ForeignKey: foreignKey(
			"payouts_test_clock_id_test_clocks_id_fk_0",
		)
			.columns(table.testClockId)
			.references((schema) => schema.testClockSchema!.id!)
			.onDelete("restrict"),
	}),
);
