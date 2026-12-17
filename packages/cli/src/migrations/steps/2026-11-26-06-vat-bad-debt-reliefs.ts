import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepStatement } from "../step";

const TABLE = "vat_bad_debt_reliefs";

const schemaOf = (dialect: SqlDialect): string =>
	dialect === "postgres" ? "current_schema()" : "database()";

const tableExists = async (
	query: QueryFn,
	dialect: SqlDialect,
): Promise<boolean> => {
	const count = Number(
		(
			await query(
				`select count(*) as total from information_schema.tables where table_schema = ${schemaOf(dialect)} and table_name = '${TABLE}'`,
			)
		).rows[0]?.total ?? 0,
	);
	return count > 0;
};

const statementsFor = (): StepStatement[] => [];

export const vatBadDebtReliefs: MigrationStep = {
	id: "2026-11-26-06-vat-bad-debt-reliefs",
	position: "after_diff",
	tables: [TABLE],
	statements: statementsFor,
	isApplied: (query, dialect) => tableExists(query, dialect),
};
