import { receiptHintKey } from "@senly/core";
import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepWindow, StepWrite } from "../step";

const ATTEMPTS = "payment_attempts";

const quote = (dialect: SqlDialect, name: string): string =>
	dialect === "postgres" ? `"${name}"` : `\`${name}\``;

const unkeyedHints = async (
	query: QueryFn,
	dialect: SqlDialect,
	window: StepWindow | null,
): Promise<Array<{ id: string; key: string }>> => {
	const q = (name: string) => quote(dialect, name);
	const range =
		window === null
			? ""
			: dialect === "postgres"
				? ` and "id" > $1 and "id" <= $2`
				: " and `id` > ? and `id` <= ?";
	const { rows } = await query(
		`select ${q("id")} as id, ${q("hint_reference")} as hint from ${q(ATTEMPTS)} where ${q("hint_reference")} is not null and ${q("hint_key")} is null${range}`,
		window === null ? [] : [window.after, window.upTo],
	);
	return rows.flatMap((row) => {
		const key = receiptHintKey(String(row.hint));
		return key === null ? [] : [{ id: String(row.id), key }];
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
						(await unkeyedHints(query, dialect, window)).length === 0,
					run: async (query) => {
						const sql =
							dialect === "postgres"
								? `update "${ATTEMPTS}" set "hint_key" = $1 where "id" = $2`
								: `update \`${ATTEMPTS}\` set \`hint_key\` = ? where \`id\` = ?`;
						for (const { id, key } of await unkeyedHints(
							query,
							dialect,
							window,
						)) {
							await query(sql, [key, id]);
						}
					},
				},
			];

export const paymentAttemptHintKeys: MigrationStep = {
	id: "2026-11-30-06-payment-attempt-hint-keys",
	position: "after_diff",
	tables: [ATTEMPTS],
	window: { table: ATTEMPTS, size: 1000 },
	statements: () => [],
	writes: writesFor,
	isApplied: async (query, dialect) =>
		(await unkeyedHints(query, dialect, null)).length === 0,
};
