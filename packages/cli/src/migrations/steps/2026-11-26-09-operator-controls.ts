import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepStatement } from "../step";

const OPERATOR_APPROVALS = "operator_approvals";
const PAYMENT_ATTEMPTS = "payment_attempts";
const CLAIMED_PAYER = "claimed_payer";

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

export const operatorControls: MigrationStep = {
	id: "2026-11-26-09-operator-controls",
	position: "after_diff",
	tables: [OPERATOR_APPROVALS, PAYMENT_ATTEMPTS],
	statements: statementsFor,
	isApplied: async (query, dialect) =>
		(await tableExists(query, dialect, OPERATOR_APPROVALS)) &&
		(await columnExists(query, dialect, PAYMENT_ATTEMPTS, CLAIMED_PAYER)),
};
