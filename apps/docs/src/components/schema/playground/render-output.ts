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
	const [postgres, mysql, migration] = await Promise.all([
		highlightSql(result.postgres),
		highlightSql(result.mysql),
		statements.length > 0
			? highlightSql(statements.map((step) => step.sql).join("\n\n"))
			: Promise.resolve(""),
	]);
	return {
		postgres,
		mysql,
		migration: {
			html: migration,
			statements: statements.length,
			refusals,
			upToDate,
		},
	};
}
