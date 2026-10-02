// "Databases disagree" and "databases agree but the rule is broken" are different failures, so both are checked.
// Each case runs on a freshly reset database so leftover state can't poison the next one.

import { generateSQL } from "@/engine/generators/sql";
import { generateTriggers } from "@/engine/generators/triggers";
import type { SchemaIR } from "@/engine/ir";
import type { MysqlOracle } from "@/harness/oracle/mysql";
import { applyMysql, runMysql } from "@/harness/oracle/mysql";
import type {
	PostgresOracle,
	StatementResult,
} from "@/harness/oracle/postgres";
import { applyPostgres, runPostgres } from "@/harness/oracle/postgres";

export type Target = "postgres" | "mysql";

export interface SemanticCase {
	name: string;
	/** Each must succeed to put the data into the state the case attacks. */
	setup: string[];
	/** The single write under test. */
	operation: string;
	expected: "accept" | "reject";
}

export interface DialectResult {
	result: StatementResult;
	setupFailure?: { statement: string; result: StatementResult };
}

export interface CaseOutcomes {
	case: SemanticCase;
	postgres: DialectResult;
	mysql: DialectResult;
}

const statementsFor = (schema: SchemaIR, dialect: Target): string[] => [
	...generateSQL({ dialect, schema }).sql,
	...generateTriggers({ dialect, schema }).sql,
];

const runOne = async (
	oracle: PostgresOracle | MysqlOracle,
	target: Target,
	testCase: SemanticCase,
): Promise<DialectResult> => {
	const run =
		target === "postgres"
			? (statement: string) => runPostgres(oracle as PostgresOracle, statement)
			: (statement: string) => runMysql(oracle as MysqlOracle, statement);
	for (const statement of testCase.setup) {
		const result = await run(statement);
		if (!result.ok) return { result, setupFailure: { statement, result } };
	}
	const result = await run(testCase.operation);
	return { result };
};

export const runLiveSemantics = async (opts: {
	postgres: PostgresOracle;
	mysql: MysqlOracle;
	schema: SchemaIR;
	cases: SemanticCase[];
}): Promise<CaseOutcomes[]> => {
	const { postgres, mysql, schema, cases } = opts;
	const apply = async (target: Target) => {
		const statements = statementsFor(schema, target);
		if (target === "postgres") {
			const applied = await applyPostgres(postgres, statements);
			if (applied.error) {
				throw new Error(
					`postgres DDL failed: ${applied.error.message}\n  ${applied.error.statement}`,
				);
			}
		} else {
			const applied = await applyMysql(mysql, statements);
			if (applied.error) {
				throw new Error(
					`mysql DDL failed: ${applied.error.message}\n  ${applied.error.statement}`,
				);
			}
		}
	};

	const outcomes: CaseOutcomes[] = [];
	for (const testCase of cases) {
		await postgres.reset();
		await mysql.reset();
		await apply("postgres");
		await apply("mysql");
		outcomes.push({
			case: testCase,
			postgres: await runOne(postgres, "postgres", testCase),
			mysql: await runOne(mysql, "mysql", testCase),
		});
	}
	return outcomes;
};

/** Any rejection counts as the declared refusal. */
export const refused = (result: StatementResult): boolean => !result.ok;

export const accepted = (result: StatementResult): boolean => result.ok;
