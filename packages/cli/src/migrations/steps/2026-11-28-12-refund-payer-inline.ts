import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepStatement } from "../step";
import { tableExists } from "../tables";

const REFUNDS = "refunds";
const REFUND_PARTIES = "refund_parties";
const DESTINATION_ROLE = "destination";

const dropped = async (query: QueryFn, dialect: SqlDialect) =>
	!(await tableExists(query, dialect, REFUND_PARTIES));

const uncopiedQuery: Record<SqlDialect, string> = {
	postgres: `select count(*) as total from "${REFUND_PARTIES}" p join "${REFUNDS}" r on r."id" = p."refund_id" where p."role" = '${DESTINATION_ROLE}' and r."payer_type" is null`,
	mysql: `select count(*) as total from \`${REFUND_PARTIES}\` p join \`${REFUNDS}\` r on r.\`id\` = p.\`refund_id\` where p.\`role\` = '${DESTINATION_ROLE}' and r.\`payer_type\` is null`,
};

const copied = async (query: QueryFn, dialect: SqlDialect) =>
	(await dropped(query, dialect)) ||
	Number((await query(uncopiedQuery[dialect])).rows[0]?.total ?? 0) === 0;

const copySql: Record<SqlDialect, string> = {
	postgres: `update "${REFUNDS}" set "payer_type" = p."payer_type", "payer_identifier" = p."payer_identifier", "payer_hash" = p."payer_hash" from "${REFUND_PARTIES}" p where p."refund_id" = "${REFUNDS}"."id" and p."role" = '${DESTINATION_ROLE}' and "${REFUNDS}"."payer_type" is null`,
	mysql: `update \`${REFUNDS}\` r join \`${REFUND_PARTIES}\` p on p.\`refund_id\` = r.\`id\` and p.\`role\` = '${DESTINATION_ROLE}' set r.\`payer_type\` = p.\`payer_type\`, r.\`payer_identifier\` = p.\`payer_identifier\`, r.\`payer_hash\` = p.\`payer_hash\` where r.\`payer_type\` is null`,
};

const dropSql: Record<SqlDialect, string> = {
	postgres: `drop table "${REFUND_PARTIES}"`,
	mysql: `drop table \`${REFUND_PARTIES}\``,
};

export const refundPayerInline: MigrationStep = {
	id: "2026-11-28-12-refund-payer-inline",
	position: "after_diff",
	tables: [REFUNDS],
	retires: [REFUND_PARTIES],
	statements: (dialect): StepStatement[] => [
		{ sql: copySql[dialect], done: (query) => copied(query, dialect) },
		{ sql: dropSql[dialect], done: (query) => dropped(query, dialect) },
	],
	isApplied: dropped,
};
