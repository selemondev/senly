import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepWrite } from "../step";

const ATTEMPTS = "payment_attempts";
const PROMPT_EXPIRES_AFTER_SECONDS = 300;
const PROMPT_WATCH_AFTER_SECONDS = 86_400;

const q = (dialect: SqlDialect, name: string): string =>
	dialect === "postgres" ? `"${name}"` : `\`${name}\``;

const after = (dialect: SqlDialect, seconds: number): string =>
	dialect === "postgres"
		? `"created_at" + interval '${seconds} seconds'`
		: `date_add(\`created_at\`, interval ${seconds} second)`;

const missing = (dialect: SqlDialect): string =>
	`${q(dialect, "flow")} = 'PUSH_PROMPT' and ${q(dialect, "watch_until")} is null`;

const unset = async (query: QueryFn, dialect: SqlDialect): Promise<number> =>
	Number(
		(
			await query(
				`select count(*) as total from ${q(dialect, ATTEMPTS)} where ${missing(dialect)}`,
			)
		).rows[0]?.total ?? 0,
	);

const backfillSql = (dialect: SqlDialect): string => {
	const expires = `coalesce(${q(dialect, "expires_at")}, ${after(dialect, PROMPT_EXPIRES_AFTER_SECONDS)})`;
	return `update ${q(dialect, ATTEMPTS)} set ${q(dialect, "watch_until")} = greatest(${expires}, ${after(dialect, PROMPT_WATCH_AFTER_SECONDS)}), ${q(dialect, "expires_at")} = ${expires} where ${missing(dialect)}`;
};

const writesFor = (dialect: SqlDialect): StepWrite[] => [
	{
		done: async (query) => (await unset(query, dialect)) === 0,
		run: async (query) => {
			await query(backfillSql(dialect));
		},
	},
];

export const promptGiveUpTimes: MigrationStep = {
	id: "2026-11-28-06-prompt-give-up-times",
	position: "after_diff",
	tables: [ATTEMPTS],
	statements: () => [],
	writes: writesFor,
	isApplied: async (query, dialect) => (await unset(query, dialect)) === 0,
};
