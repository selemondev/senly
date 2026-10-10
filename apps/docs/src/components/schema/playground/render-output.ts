import { highlightSql } from "./highlight-sql";
import type { EngineResponse, MigrationNotice } from "./protocol";

type EngineResult = Extract<EngineResponse, { ok: true }>;

/** One engine result with its SQL highlighted, ready for the output tabs. */
export interface RenderedOutput {
	postgres: string;
	mysql: string;
	migration: {
		html: string;
		statements: number;
		refusals: MigrationNotice[];
		upToDate: boolean;
	};
}

export async function renderOutput(
	result: EngineResult,
): Promise<RenderedOutput> {
	const { statements, refusals, upToDate } = result.migration;
	const onTables = statements.filter((step) => step.kind !== "registry");
	const recorded = onTables.length < statements.length;
	const shown = [
		...onTables.map((step) => step.sql),
		...(recorded ? ["-- Record Senly's tables in senly_tables"] : []),
	];
	const [postgres, mysql, migration] = await Promise.all([
		highlightSql(result.postgres),
		highlightSql(result.mysql),
		shown.length > 0 ? highlightSql(shown.join("\n\n")) : Promise.resolve(""),
	]);
	return {
		postgres,
		mysql,
		migration: {
			html: migration,
			statements: onTables.length + (recorded ? 1 : 0),
			refusals,
			upToDate,
		},
	};
}
