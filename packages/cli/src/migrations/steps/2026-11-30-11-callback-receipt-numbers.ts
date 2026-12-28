import { stkCallbackReceiptNumber } from "@senly/provider/daraja";
import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepWindow, StepWrite } from "../step";

const RECORDS = "provider_event_records";

const quote = (dialect: SqlDialect, name: string): string =>
	dialect === "postgres" ? `"${name}"` : `\`${name}\``;

const unnumberedReceipts = async (
	query: QueryFn,
	dialect: SqlDialect,
	window: StepWindow | null,
): Promise<Array<{ id: string; receipt: string }>> => {
	const q = (name: string) => quote(dialect, name);
	const range =
		window === null
			? ""
			: dialect === "postgres"
				? ` and "id" > $1 and "id" <= $2`
				: " and `id` > ? and `id` <= ?";
	const { rows } = await query(
		`select ${q("id")} as id, ${q("raw_payload")} as payload from ${q(RECORDS)} where ${q("event_type")} = 'stk.callback' and ${q("provider_receipt_number")} is null${range}`,
		window === null ? [] : [window.after, window.upTo],
	);
	return rows.flatMap((row) => {
		const receipt = stkCallbackReceiptNumber(String(row.payload));
		return receipt === null ? [] : [{ id: String(row.id), receipt }];
	});
};

const writesFor = (
	dialect: SqlDialect,
	window: StepWindow | null,
): StepWrite[] =>
	window === null
		? []
		: [
				{
					done: async (query) =>
						(await unnumberedReceipts(query, dialect, window)).length === 0,
					run: async (query) => {
						const sql =
							dialect === "postgres"
								? `update "${RECORDS}" set "provider_receipt_number" = $1 where "id" = $2`
								: `update \`${RECORDS}\` set \`provider_receipt_number\` = ? where \`id\` = ?`;
						for (const { id, receipt } of await unnumberedReceipts(
							query,
							dialect,
							window,
						)) {
							await query(sql, [receipt, id]);
						}
					},
				},
			];

export const callbackReceiptNumbers: MigrationStep = {
	id: "2026-11-30-11-callback-receipt-numbers",
	position: "after_diff",
	tables: [RECORDS],
	window: { table: RECORDS, size: 1000 },
	statements: () => [],
	writes: writesFor,
	isApplied: async (query, dialect) =>
		(await unnumberedReceipts(query, dialect, null)).length === 0,
};
