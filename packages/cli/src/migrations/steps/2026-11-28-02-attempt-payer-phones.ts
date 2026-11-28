import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepWindow, StepWrite } from "../step";

const ATTEMPTS = "payment_attempts";

const quote = (dialect: SqlDialect, name: string): string =>
	dialect === "postgres" ? `"${name}"` : `\`${name}\``;

const plusPrefixedPhone = (dialect: SqlDialect): string => {
	const q = (name: string) => quote(dialect, name);
	return `${q("payer_type")} = 'phone' and ${q("payer_identifier")} like '+254%' and char_length(${q("payer_identifier")}) = 13`;
};

const rangeWhere = (dialect: SqlDialect): string =>
	dialect === "postgres"
		? `"id" > $1 and "id" <= $2`
		: "`id` > ? and `id` <= ?";

const plusPrefixedPhones = async (
	query: QueryFn,
	dialect: SqlDialect,
	window: StepWindow | null,
): Promise<number> => {
	const range = window === null ? "" : ` and ${rangeWhere(dialect)}`;
	const params = window === null ? [] : [window.after, window.upTo];
	return Number(
		(
			await query(
				`select count(*) as total from ${quote(dialect, ATTEMPTS)} where ${plusPrefixedPhone(dialect)}${range}`,
				params,
			)
		).rows[0]?.total ?? 0,
	);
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
						(await plusPrefixedPhones(query, dialect, window)) === 0,
					run: async (query) => {
						const payer = quote(dialect, "payer_identifier");
						await query(
							`update ${quote(dialect, ATTEMPTS)} set ${payer} = substr(${payer}, 2) where ${plusPrefixedPhone(dialect)} and ${rangeWhere(dialect)}`,
							[window.after, window.upTo],
						);
					},
				},
			];

export const attemptPayerPhones: MigrationStep = {
	id: "2026-11-28-02-attempt-payer-phones",
	position: "after_diff",
	tables: [ATTEMPTS],
	window: { table: ATTEMPTS, size: 1000 },
	statements: () => [],
	writes: writesFor,
	isApplied: async (query, dialect) =>
		(await plusPrefixedPhones(query, dialect, null)) === 0,
};
