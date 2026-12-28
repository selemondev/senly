import {
	column,
	defineTable,
	foreignKey,
	index,
	nonNegative,
	unique,
} from "@senly/schema";
import type { Money } from "@senly/shared";

import type { Metadata } from "@/core/utils/metadata";

import type { SplitCurrency, SplitShareInput } from "./types";

export const splitRecipientsSchema = defineTable(
	"split_recipients",
	{
		id: column.string("id", { length: 48 }).primaryKey(),
		name: column.string("name", { length: 255 }).notNull(),
		externalId: column.string("external_id", { length: 255 }),
		status: column
			.enum("status", ["active", "paused"] as const, {
				enumName: "split_recipient_status",
			})
			.default("active")
			.notNull(),
		destinationType: column
			.enum("destination_type", ["mobile_money"] as const, {
				enumName: "split_destination_type",
			})
			.default("mobile_money")
			.notNull(),
		destinationPhone: column
			.string("destination_phone", { length: 32 })
			.notNull(),
		mode: column
			.enum("mode", ["instant", "manual"] as const, {
				enumName: "split_payout_mode",
			})
			.default("instant")
			.notNull(),
		minimumPayoutJson: column
			.json("minimum_payout_json")
			.$type<readonly Money<SplitCurrency>[]>()
			.default([])
			.notNull(),
		payoutFeeJson: column
			.json("payout_fee_json")
			.$type<readonly Money<SplitCurrency>[]>()
			.default([])
			.notNull(),
		metadataJson: column
			.json("metadata_json")
			.$type<Metadata>()
			.default({})
			.notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		splitRecipientsExternalIdUnique: unique(
			"split_recipients_external_id_unique",
		).on(table.externalId),
	}),
);

export const splitRulesSchema = defineTable(
	"split_rules",
	{
		id: column.string("id", { length: 48 }).primaryKey(),
		scopeType: column
			.enum(
				"scope_type",
				[
					"account",
					"product",
					"price",
					"checkout_session",
					"payment_intent",
				] as const,
				{ enumName: "split_rule_scope_type" },
			)
			.notNull(),
		scopeId: column.string("scope_id", { length: 128 }),
		currency: column.string("currency", { length: 3 }).notNull(),
		activeScopeKey: column.string("active_scope_key", { length: 255 }),
		base: column
			.enum("base", ["pre_tax", "gross"] as const, {
				enumName: "split_calculation_base",
			})
			.default("pre_tax")
			.notNull(),
		refundPolicy: column
			.enum("refund_policy", ["carry_negative", "unpaid_only"] as const, {
				enumName: "split_refund_policy",
			})
			.default("carry_negative")
			.notNull(),
		releaseDelayHours: column
			.integer("release_delay_hours")
			.default(0)
			.notNull(),
		sharesJson: column
			.json("shares_json")
			.$type<readonly SplitShareInput[]>()
			.notNull(),
		active: column.boolean("active").default(true).notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		archivedAt: column.timestamptz("archived_at"),
	},
	(table) => ({
		currencyFk: foreignKey("split_rules_currency_registry_fk")
			.columns(table.currency)
			.references((schema) => schema.currencySchema!.code!)
			.onDelete("restrict")
			.onUpdate("restrict"),
		splitRulesActiveScopeKeyUnique: unique(
			"split_rules_active_scope_key_unique",
		).on(table.activeScopeKey),
		splitRulesScopeLookupIdx: index("split_rules_scope_lookup_idx").on(
			table.scopeType,
			table.scopeId,
			table.currency,
			table.active,
		),
		splitRulesReleaseDelayHoursCheck: nonNegative(
			"split_rules_release_delay_hours_check",
			table.releaseDelayHours,
		),
	}),
);

export const splitPayoutsSchema = defineTable(
	"split_payouts",
	{
		id: column.string("id", { length: 48 }).primaryKey(),
		recipientId: column.string("recipient_id", { length: 48 }).notNull(),
		currency: column.string("currency", { length: 3 }).notNull(),
		explicitAmount: column.boolean("explicit_amount"),
		grossAmount: column.integer("gross_amount").notNull(),
		feeAmount: column.integer("fee_amount").default(0).notNull(),
		netAmount: column.integer("net_amount").notNull(),
		status: column
			.enum(
				"status",
				["pending", "processing", "succeeded", "failed"] as const,
				{
					enumName: "split_payout_status",
				},
			)
			.default("pending")
			.notNull(),
		providerOriginatorConversationId: column.string(
			"provider_originator_conversation_id",
			{ length: 128 },
		),
		providerConversationId: column.string("provider_conversation_id", {
			length: 128,
		}),
		providerTransactionId: column.string("provider_transaction_id", {
			length: 128,
		}),
		retriedFromId: column.string("retried_from_id", { length: 48 }),
		failureCode: column.string("failure_code", { length: 128 }),
		retryable: column.boolean("retryable").default(false).notNull(),
		idempotencyKey: column.string("idempotency_key", { length: 255 }).notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		completedAt: column.timestamptz("completed_at"),
	},
	(table) => ({
		currencyFk: foreignKey("split_payouts_currency_registry_fk")
			.columns(table.currency)
			.references((schema) => schema.currencySchema!.code!)
			.onDelete("restrict")
			.onUpdate("restrict"),
		splitPayoutsIdempotencyKeyUnique: unique(
			"split_payouts_idempotency_key_unique",
		).on(table.idempotencyKey),
		splitPayoutsProviderOriginatorConvUnique: unique(
			"split_payouts_provider_originator_conversation_id_unique",
		).on(table.providerOriginatorConversationId),
		splitPayoutsProviderConvUnique: unique(
			"split_payouts_provider_conversation_id_unique",
		).on(table.providerConversationId),
		splitPayoutsRecipientStatusCreatedIdx: index(
			"split_payouts_recipient_status_created_idx",
		).on(table.recipientId, table.status, table.createdAt),
		splitPayoutsStatusCreatedIdx: index("split_payouts_status_created_idx").on(
			table.status,
			table.createdAt,
		),
		splitPayoutsRecipientIdFk: foreignKey("split_payouts_recipient_id_fk")
			.columns(table.recipientId)
			.references((schema) => schema.splitRecipients!.id!)
			.onDelete("restrict"),
	}),
);

export const splitLedgerEntriesSchema = defineTable(
	"split_ledger_entries",
	{
		id: column.string("id", { length: 48 }).primaryKey(),
		recipientId: column.string("recipient_id", { length: 48 }).notNull(),
		currency: column.string("currency", { length: 3 }).notNull(),
		kind: column
			.enum(
				"kind",
				[
					"allocation_credit",
					"allocation_released",
					"pending_refund_debit",
					"refund_debit",
					"payout_reserved",
					"payout_settled",
					"payout_released",
				] as const,
				{ enumName: "split_ledger_entry_kind" },
			)
			.notNull(),
		amount: column.integer("amount").notNull(),
		ruleId: column.string("rule_id", { length: 48 }),
		refundPolicy: column.enum(
			"refund_policy",
			["carry_negative", "unpaid_only"] as const,
			{ enumName: "split_refund_policy" },
		),
		paymentIntentId: column.string("payment_intent_id", { length: 64 }),
		lineItemId: column.string("line_item_id", { length: 64 }),
		refundId: column.string("refund_id", { length: 64 }),
		splitPayoutId: column.string("split_payout_id", { length: 48 }),
		availableAt: column.timestamptz("available_at"),
		idempotencyKey: column.string("idempotency_key", { length: 255 }).notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		currencyFk: foreignKey("split_ledger_entries_currency_registry_fk")
			.columns(table.currency)
			.references((schema) => schema.currencySchema!.code!)
			.onDelete("restrict")
			.onUpdate("restrict"),
		splitLedgerEntriesIdempotencyKeyUnique: unique(
			"split_ledger_entries_idempotency_key_unique",
		).on(table.idempotencyKey),
		splitLedgerEntriesRecipientCurrencyCreatedIdx: index(
			"split_ledger_entries_recipient_currency_created_idx",
		).on(table.recipientId, table.currency, table.createdAt),
		splitLedgerEntriesPaymentIntentRecipientIdx: index(
			"split_ledger_entries_payment_intent_recipient_idx",
		).on(table.paymentIntentId, table.recipientId),
		splitLedgerEntriesAvailableAtIdx: index(
			"split_ledger_entries_available_at_idx",
		).on(table.availableAt),
		splitLedgerEntriesRecipientIdFk: foreignKey(
			"split_ledger_entries_recipient_id_fk",
		)
			.columns(table.recipientId)
			.references((schema) => schema.splitRecipients!.id!)
			.onDelete("restrict"),
		splitLedgerEntriesSplitPayoutIdFk: foreignKey(
			"split_ledger_entries_split_payout_id_fk",
		)
			.columns(table.splitPayoutId)
			.references((schema) => schema.splitPayouts!.id!)
			.onDelete("restrict"),
	}),
);

export const splitRefundReceiptsSchema = defineTable(
	"split_refund_receipts",
	{
		id: column.string("id", { length: 64 }).primaryKey(),
		paymentIntentId: column
			.string("payment_intent_id", { length: 64 })
			.notNull(),
		currency: column.string("currency", { length: 3 }).notNull(),
		amount: column.integer("amount").notNull(),
		applied: column.boolean("applied").default(false).notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		currencyFk: foreignKey("split_refund_receipts_currency_registry_fk")
			.columns(table.currency)
			.references((schema) => schema.currencySchema!.code!)
			.onDelete("restrict")
			.onUpdate("restrict"),
		payment: index("split_refund_receipts_payment_idx").on(
			table.paymentIntentId,
			table.createdAt,
		),
	}),
);

export const splitOutboxSchema = defineTable(
	"split_outbox",
	{
		id: column.string("id", { length: 255 }).primaryKey(),
		sourceId: column.string("source_id", { length: 64 }).notNull(),
		payload: column.json("payload").notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		source: index("split_outbox_source_idx").on(table.sourceId),
		created: index("split_outbox_created_idx").on(table.createdAt),
	}),
);

export const splitsTables = {
	splitRecipients: splitRecipientsSchema,
	splitRules: splitRulesSchema,
	splitLedgerEntries: splitLedgerEntriesSchema,
	splitPayouts: splitPayoutsSchema,
	splitRefundReceipts: splitRefundReceiptsSchema,
	splitOutbox: splitOutboxSchema,
};
