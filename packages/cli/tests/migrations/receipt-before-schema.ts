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

const receiptsBefore = (): TableIR => {
	const builder = current.paymentReceiptSchema;
	if (builder === undefined || !("$ir" in builder)) {
		throw new Error("No table builder named paymentReceiptSchema");
	}
	const table = builder.$ir();
	return {
		...table,
		columns: Object.fromEntries(
			Object.entries(table.columns).filter(
				([, column]) => !ADDED.includes(column.name),
			),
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
	tables: { ...current, paymentReceiptSchema: receiptsBefore() },
	plugins: [],
});
