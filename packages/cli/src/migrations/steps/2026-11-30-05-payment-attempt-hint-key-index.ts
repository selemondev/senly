import type { QueryFn } from "@senly/schema/engine";

import type { MigrationStep } from "../step";
import { onlineIndexStep } from "./online-index";

const hintKeyIndex = onlineIndexStep({
	id: "2026-11-30-05-payment-attempt-hint-key-index",
	table: "payment_attempts",
	index: "payment_attempt_hint_key_idx",
	columns: ["provider", "network", "hint_key"],
});

const hintKeyColumnExists = async (query: QueryFn): Promise<boolean> =>
	(
		await query(
			"select 1 as found from information_schema.columns where table_schema = current_schema() and table_name = 'payment_attempts' and column_name = 'hint_key'",
		)
	).rows.length > 0;

export const paymentAttemptHintKeyIndex: MigrationStep = {
	...hintKeyIndex,
	statements: (dialect, window) =>
		dialect === "postgres"
			? [
					{
						sql: 'alter table "payment_attempts" add column if not exists "hint_key" varchar(255) collate pg_catalog.ucs_basic',
						done: hintKeyColumnExists,
					},
					...hintKeyIndex.statements(dialect, window),
				]
			: [],
	isApplied: async (query, dialect) =>
		dialect === "mysql" || (await hintKeyIndex.isApplied(query, dialect)),
};
