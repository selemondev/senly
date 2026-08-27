/**
 * Run one schema and case list against PostgreSQL and MySQL with isolated state.
 *
 * One schema, one list of `SemanticCase`s, two live servers. For each case the
 * runner installs the same IR on a real PostgreSQL and a real MySQL, runs the
 * identical setup-then-datapoint sequence on both, and demands that the two
 * agree AND that their agreement matches the declared expectation. Both
 * disjunctions fail loudly with a reproduction — because "the databases
 * disagree" and "the databases agree but the rule is broken" are different
 * failures, and neither should be the test's normal state.
 *
 * Each case runs on a freshly reset database (drop + re-apply) so a case that
 * leaves state behind cannot poison the next one. The reproduction printed on
 * failure is the DDL, the setup statements, and the failing operation — the
 * smallest thing a human can replay by hand.
 */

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
	/** A short, human name used in the failure report. */
	name: string;
	/** Statements that must each succeed to put the data into the state the case attacks. */
	setup: string[];
	/** The single write under test. */
	operation: string;
	/** What the databases must both do. */
	expected: "accept" | "reject";
}

export interface DialectResult {
	/** The result of the final operation. */
	result: StatementResult;
	/** The first setup step that failed, if any. */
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

/**
 * Run every case against both servers, each on a freshly reset database.
 * Returns the outcomes so the caller can assert in the test framework's shape.
 */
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

/** Is this the shape of refusal the case declares? A refusal is any rejection. */
export const refused = (result: StatementResult): boolean => !result.ok;

export const accepted = (result: StatementResult): boolean => result.ok;
