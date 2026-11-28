import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepStatement } from "../step";

const REFUND_PARTIES = "refund_parties";
const PAYMENT_ATTEMPTS = "payment_attempts";
const PAYMENT_RECEIPTS = "payment_receipts";
const PAYER_REMOVED_AT = "payer_removed_at";

const schemaOf = (dialect: SqlDialect): string =>
	dialect === "postgres" ? "current_schema()" : "database()";

const tableExists = async (
	query: QueryFn,
	dialect: SqlDialect,
	table: string,
): Promise<boolean> => {
	const count = Number(
		(
			await query(
				`select count(*) as total from information_schema.tables where table_schema = ${schemaOf(dialect)} and table_name = '${table}'`,
			)
		).rows[0]?.total ?? 0,
	);
	return count > 0;
};

const columnExists = async (
	query: QueryFn,
	dialect: SqlDialect,
	table: string,
	column: string,
): Promise<boolean> => {
	const count = Number(
		(
			await query(
				`select count(*) as total from information_schema.columns where table_schema = ${schemaOf(dialect)} and table_name = '${table}' and column_name = '${column}'`,
			)
		).rows[0]?.total ?? 0,
	);
	return count > 0;
};

const statementsFor = (): StepStatement[] => [];

export const payerRetention: MigrationStep = {
	id: "2026-11-26-08-payer-retention",
	position: "after_diff",
	tables: [PAYMENT_ATTEMPTS, PAYMENT_RECEIPTS, REFUND_PARTIES],
	statements: statementsFor,
	isApplied: async (query, dialect) =>
		(await tableExists(query, dialect, REFUND_PARTIES)) &&
		(await columnExists(query, dialect, PAYMENT_ATTEMPTS, PAYER_REMOVED_AT)) &&
		(await columnExists(query, dialect, PAYMENT_RECEIPTS, PAYER_REMOVED_AT)),
};
