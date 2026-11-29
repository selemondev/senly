import { column, defineTable, unique } from "@senly/schema";
import type { TableIR } from "@senly/schema/engine";
import { buildSchema } from "@senly/schema/engine";

import { SENLY_TABLES_VERSION } from "@/core/db/schema";
import { resolveSenlyTablesAtVersion } from "@/core/schema-registry";

const ADDED: readonly string[] = [
	"status",
	"status_changes",
	"network",
	"asset_id",
	"asset_amount",
	"payer_type",
	"payer_identifier",
	"payer_hash",
	"account",
	"occurred_at",
	"settled_at",
	"review_reason",
	"raw",
];

const current = resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables;

const legacyReceipt = defineTable("payment_receipts", {
	providerRecordedAt: column.timestamptz("provider_recorded_at").notNull(),
	receiverAccountId: column
		.string("receiver_account_id", { length: 50 })
		.notNull(),
	rawPayload: column.json("raw_payload").notNull(),
}).$ir();

const legacyIntent = defineTable(
	"payment_intents",
	{
		phoneNumber: column.string("phone_number", { length: 20 }).notNull(),
		paymentProvider: column
			.string("payment_provider", { length: 50 })
			.notNull(),
		providerTransactionId: column.string("provider_transaction_id", {
			length: 255,
		}),
		providerMetadata: column.json("provider_metadata"),
		lastError: column.json("last_error"),
	},
	(table) => ({
		paymentIntentProviderTransactionIdxUnique: unique(
			"payment_intent_provider_transaction_idx",
		)
			.on(table.providerTransactionId)
			.when(table.providerTransactionId.isNotNull()),
	}),
).$ir();

export const paymentIntentsWithLegacyColumns = (): TableIR => {
	const builder = current.paymentIntentSchema;
	if (builder === undefined || !("$ir" in builder)) {
		throw new Error("No table builder named paymentIntentSchema");
	}
	const table = builder.$ir();
	return {
		...table,
		columns: {
			...table.columns,
			...legacyIntent.columns,
		},
		uniques: [...table.uniques, ...legacyIntent.uniques],
		mutationGuard:
			table.mutationGuard?.predicate.kind === "old_column_in"
				? {
						...table.mutationGuard,
						predicate: {
							...table.mutationGuard.predicate,
							writable: [
								...(table.mutationGuard.predicate.writable ?? []),
								"provider_metadata",
								"last_error",
							],
						},
					}
				: table.mutationGuard,
	};
};

const receiptsBefore = (): TableIR => {
	const builder = current.paymentReceiptSchema;
	if (builder === undefined || !("$ir" in builder)) {
		throw new Error("No table builder named paymentReceiptSchema");
	}
	const table = builder.$ir();
	return {
		...table,
		columns: {
			...Object.fromEntries(
				Object.entries(table.columns).filter(
					([, col]) => !ADDED.includes(col.name),
				),
			),
			...legacyReceipt.columns,
		},
		indexes: table.indexes.filter(
			(entry) => !entry.columns.some((ref) => ADDED.includes(ref.name)),
		),
		uniques: table.uniques.map((entry) =>
			entry.name === "payment_receipts_provider_network_receipt_idx"
				? {
						...entry,
						name: "payment_receipts_provider_transaction_idx",
						columns: entry.columns.filter((ref) => ref.name !== "network"),
					}
				: entry,
		),
	};
};

export const schemaBeforeReceiptStatus = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: {
		...current,
		paymentIntentSchema: paymentIntentsWithLegacyColumns(),
		paymentReceiptSchema: receiptsBefore(),
	},
	plugins: [],
});
