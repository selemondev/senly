import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepStatement } from "../step";

const REFUNDS = "refunds";
const TRANSFER_NOT_FOUND_SINCE = "transfer_not_found_since";

const schemaOf = (dialect: SqlDialect): string =>
	dialect === "postgres" ? "current_schema()" : "database()";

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

export const refundTransferClock: MigrationStep = {
	id: "2026-11-26-11-refund-transfer-clock",
	position: "after_diff",
	tables: [REFUNDS],
	statements: statementsFor,
	isApplied: (query, dialect) =>
		columnExists(query, dialect, REFUNDS, TRANSFER_NOT_FOUND_SINCE),
};
