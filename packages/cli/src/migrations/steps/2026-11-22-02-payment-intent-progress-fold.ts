import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepStatement } from "../step";
import { tableExists } from "../tables";

const PROGRESS = "payment_intent_progress";

const COPY: Record<SqlDialect, string> = {
	postgres: `update "payment_intents" as i set "latest_attempt_id" = p."latest_attempt_id", "amount_received" = p."amount_received" from "${PROGRESS}" as p where p."payment_intent_id" = i."id"`,
	mysql: `update \`payment_intents\` as i join \`${PROGRESS}\` as p on p.\`payment_intent_id\` = i.\`id\` set i.\`latest_attempt_id\` = p.\`latest_attempt_id\`, i.\`amount_received\` = p.\`amount_received\``,
};

const DROP: Record<SqlDialect, string> = {
	postgres: `drop table "${PROGRESS}"`,
	mysql: `drop table \`${PROGRESS}\``,
};

const folded = async (query: QueryFn, dialect: SqlDialect) =>
	!(await tableExists(query, dialect, PROGRESS));

export const paymentIntentProgressFold: MigrationStep = {
	id: "2026-11-22-02-payment-intent-progress-fold",
	position: "after_diff",
	tables: ["payment_intents"],
	retires: [PROGRESS],
	statements: (dialect): StepStatement[] => [
		{ sql: COPY[dialect], done: (query) => folded(query, dialect) },
		{ sql: DROP[dialect], done: (query) => folded(query, dialect) },
	],
	isApplied: folded,
};
