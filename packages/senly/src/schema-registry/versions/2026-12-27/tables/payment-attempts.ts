import {
	check,
	column,
	defineTable,
	foreignKey,
	index,
	positive,
	unique,
} from "@senly/schema";

const PAYMENT_ATTEMPT_FLOWS = [
	"PUSH_PROMPT",
	"PAYER_TRANSFER",
	"UNSOLICITED",
	"HOSTED",
	"POPUP",
] as const;

const PAYMENT_ATTEMPT_STATUSES = [
	"STARTED",
	"PENDING",
	"OUTCOME_UNKNOWN",
	"SUCCEEDED",
	"SUCCEEDED_LATE",
	"FAILED",
	"SUPERSEDED",
] as const;

export const paymentAttemptSchema = defineTable(
	"payment_attempts",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		paymentIntentId: column.uuid("payment_intent_id").notNull(),
		provider: column.string("provider", { length: 64 }).notNull(),
		network: column.string("network", { length: 64 }).notNull(),
		account: column.string("account", { length: 128 }).notNull(),
		flow: column
			.enum("flow", PAYMENT_ATTEMPT_FLOWS, {
				enumName: "payment_attempt_flow",
			})
			.notNull(),
		status: column
			.enum("status", PAYMENT_ATTEMPT_STATUSES, {
				enumName: "payment_attempt_status",
			})
			.default("STARTED")
			.notNull(),
		reference: column.string("reference", { length: 255 }),
		providerReference: column.string("provider_reference", { length: 255 }),
		linkReference: column.string("link_reference", { length: 255 }),
		payerType: column.string("payer_type", { length: 32 }),
		payerIdentifier: column.string("payer_identifier", { length: 255 }),
		payerHash: column.string("payer_hash", { length: 64 }),
		claimedPayer: column.string("claimed_payer", { length: 255 }),
		payerRemovedAt: column.timestamptz("payer_removed_at"),
		amount: column.bigint("amount").notNull(),
		currency: column.string("currency", { length: 3 }).notNull(),
		assetId: column.string("asset_id", { length: 128 }).notNull(),
		assetSymbol: column.string("asset_symbol", { length: 32 }).notNull(),
		assetDecimals: column.integer("asset_decimals").notNull(),
		assetUnit: column.string("asset_unit", { length: 3 }).notNull(),
		assetAmount: column
			.decimal("asset_amount", { precision: 38, scale: 0 })
			.notNull(),
		assetOffset: column
			.decimal("asset_offset", { precision: 38, scale: 0 })
			.default("0")
			.notNull(),
		assetAmountReceived: column
			.decimal("asset_amount_received", { precision: 38, scale: 0 })
			.default("0")
			.notNull(),
		nextAction: column.json("next_action"),
		lastError: column.json("last_error"),
		raw: column.json("raw"),
		receiptId: column.uuid("receipt_id"),
		hintReference: column.string("hint_reference", { length: 255 }),
		hintKey: column.string("hint_key", { length: 255 }),
		hintCheckedAt: column.timestamptz("hint_checked_at"),
		dunningAttempt: column.integer("dunning_attempt"),
		sentAt: column.timestamptz("sent_at"),
		checkedAt: column.timestamptz("checked_at"),
		reconciliationRequiredAt: column.timestamptz("reconciliation_required_at"),
		expiresAt: column.timestamptz("expires_at"),
		watchUntil: column.timestamptz("watch_until"),
		nextCheckAt: column.timestamptz("next_check_at"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		paymentAttemptIntentIdx: index("payment_attempt_intent_idx").on(
			table.paymentIntentId,
			table.createdAt,
		),
		paymentAttemptProviderCreatedAtIdx: index(
			"payment_attempt_provider_created_at_idx",
		).on(table.provider, table.createdAt),
		paymentAttemptPayerRetentionIdx: index(
			"payment_attempt_payer_retention_idx",
		).on(table.payerType, table.payerRemovedAt, table.updatedAt),
		paymentAttemptPayerCreatedIdx: index(
			"payment_attempt_payer_created_idx",
		).on(table.payerIdentifier, table.payerType, table.createdAt),
		paymentAttemptHintKeyIdx: index("payment_attempt_hint_key_idx").on(
			table.provider,
			table.network,
			table.hintKey,
		),
		paymentAttemptProviderReferenceIdx: unique(
			"payment_attempt_provider_reference_idx",
		)
			.on(table.provider, table.providerReference)
			.when(table.providerReference.isNotNull()),
		paymentAttemptLiveIdx: unique("payment_attempt_live_idx")
			.on(table.paymentIntentId)
			.when(table.status.in(["STARTED", "PENDING", "OUTCOME_UNKNOWN"])),
		paymentAttemptSucceededIdx: unique("payment_attempt_succeeded_idx")
			.on(table.paymentIntentId)
			.when(table.status.eq("SUCCEEDED")),
		paymentAttemptAssetUnitCheck: check(
			"payment_attempt_asset_unit_check",
			table.assetUnit.eq(table.currency),
		),
		paymentAttemptCurrencyFormatCheck: check(
			"payment_attempt_currency_format_check",
			table.currency.matches("^[A-Z]{3}$"),
		),
		paymentAttemptAssetUnitFormatCheck: check(
			"payment_attempt_asset_unit_format_check",
			table.assetUnit.matches("^[A-Z]{3}$"),
		),
		paymentAttemptDunningAttemptCheck: positive(
			"payment_attempt_dunning_attempt_check",
			table.dunningAttempt,
		),
		paymentAttemptsPaymentIntentIdPaymentIntentsIdFk0ForeignKey: foreignKey(
			"payment_attempts_payment_intent_id_payment_intents_id_fk_0",
		)
			.columns(table.paymentIntentId)
			.references((schema) => schema.paymentIntentSchema!.id!)
			.onDelete("restrict"),
		paymentAttemptsReceiptIdPaymentReceiptsIdFk1ForeignKey: foreignKey(
			"payment_attempts_receipt_id_payment_receipts_id_fk_1",
		)
			.columns(table.receiptId)
			.references((schema) => schema.paymentReceiptSchema!.id!)
			.onDelete("restrict"),
	}),
);
