import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepStatement } from "../step";

const HEALTH = "provider_network_health";
const HOLD_SETTLEMENT = "hold_settlement";

const schemaOf = (dialect: SqlDialect): string =>
	dialect === "postgres" ? "current_schema()" : "database()";

const columnExists = async (
	query: QueryFn,
	dialect: SqlDialect,
): Promise<boolean> =>
	Number(
		(
			await query(
				`select count(*) as total from information_schema.columns where table_schema = ${schemaOf(dialect)} and table_name = '${HEALTH}' and column_name = '${HOLD_SETTLEMENT}'`,
			)
		).rows[0]?.total ?? 0,
	) > 0;

const statementsFor = (): StepStatement[] => [];

export const networkHoldSettlement: MigrationStep = {
	id: "2026-11-28-07-network-hold-settlement",
	position: "after_diff",
	tables: [HEALTH],
	statements: statementsFor,
	isApplied: columnExists,
};
