import type { QueryFn } from "@senly/schema/engine";

import type { MigrationStep } from "../step";
import { onlineIndexStep } from "./online-index";

const ID = "2026-11-30-10-callback-receipt-lookup-indexes";

const INDEXES = [
	onlineIndexStep({
		id: ID,
		table: "provider_event_records",
		index: "provider_event_records_stk_receipt_idx",
		columns: ["event_type", "provider_receipt_number"],
	}),
	onlineIndexStep({
		id: ID,
		table: "provider_callbacks",
		index: "provider_callbacks_receipt_number_idx",
		columns: ["receipt_number"],
	}),
];

const receiptColumnExists = async (query: QueryFn): Promise<boolean> =>
	(
		await query(
			"select 1 as found from information_schema.columns where table_schema = current_schema() and table_name = 'provider_event_records' and column_name = 'provider_receipt_number'",
		)
	).rows.length > 0;

export const callbackReceiptLookupIndexes: MigrationStep = {
	id: ID,
	position: "before_diff",
	tables: ["provider_event_records", "provider_callbacks"],
	statements: (dialect, window) =>
		dialect === "postgres"
			? [
					{
						sql: 'alter table "provider_event_records" add column if not exists "provider_receipt_number" varchar(64) collate pg_catalog.ucs_basic',
						done: receiptColumnExists,
					},
					...INDEXES.flatMap((index) => index.statements(dialect, window)),
				]
			: [],
	isApplied: async (query, dialect) => {
		if (dialect === "mysql") return true;
		for (const index of INDEXES) {
			if (!(await index.isApplied(query, dialect))) return false;
		}
		return true;
	},
};
