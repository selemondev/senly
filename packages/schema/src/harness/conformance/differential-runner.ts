// The oracle shares no code with the SQL generators, so it catches both databases being wrong the same way.
// One abstract `Statement` renders to both dialects, so the live and abstract halves can't drift.
import type { Dialect, SchemaIR } from "@/engine/ir";
import type { Verdict } from "@/harness/conformance/semantic-oracle";
import { SemanticOracle } from "@/harness/conformance/semantic-oracle";
import type { Statement } from "@/harness/write-sequences";
import { renderStatement } from "@/harness/write-sequences";

export interface DifferentialCase {
	name: string;
	setup: Statement[];
	attack: Statement;
	expected: Verdict;
}

export type Observer = "plan" | "oracle" | "postgres" | "mysql";

export interface DifferentialVerdict {
	observer: Observer;
	verdict?: Verdict;
	/** Why the observer could not decide (outside oracle scope or runtime error). */
	error?: string;
}

export interface DifferentialOutcome {
	case: DifferentialCase;
	verdicts: Partial<Record<Observer, Verdict>>;
	errors: Partial<Record<Observer, string>>;
}

export const oracleVerdict = (
	schema: SchemaIR,
	testCase: DifferentialCase,
): DifferentialVerdict => {
	const oracle = new SemanticOracle(schema);
	for (const step of testCase.setup) {
		const decision = oracle.apply(step);
		if (decision.verdict === "reject") {
			return {
				observer: "oracle",
				verdict: "reject",
				error: `setup rejected: ${decision.reason ?? "unknown"}`,
			};
		}
	}
	const decision = oracle.apply(testCase.attack);
	return { observer: "oracle", verdict: decision.verdict };
};

export const renderCase = (
	dialect: Dialect,
	testCase: DifferentialCase,
): string[] => [
	...testCase.setup.map((statement) => renderStatement(dialect, statement)),
	renderStatement(dialect, testCase.attack),
];

/** A failing setup aborts and reports itself, so a fixture bug never reads as a passing case. */
export const liveVerdict = async (
	run: (sql: string) => Promise<{ ok: boolean }>,
	observer: "postgres" | "mysql",
	testCase: DifferentialCase,
): Promise<DifferentialVerdict> => {
	try {
		for (const statement of testCase.setup) {
			const result = await run(renderStatement(observer, statement));
			if (!result.ok) {
				return {
					observer,
					verdict: "reject",
					error: `setup rejected: ${statement.kind}`,
				};
			}
		}
		const result = await run(renderStatement(observer, testCase.attack));
		return { observer, verdict: result.ok ? "accept" : "reject" };
	} catch (error) {
		return { observer, verdict: undefined, error: String(error) };
	}
};

/** Every case runs on freshly reset databases, so no case's data leaks into the next. */
export const runDifferential = async (opts: {
	schema: SchemaIR;
	cases: DifferentialCase[];
	statementsFor: (dialect: Dialect) => string[];
	resetPostgres: () => Promise<void>;
	applyPostgres: (
		statements: string[],
	) => Promise<{ error?: { message: string } }>;
	resetMysql: () => Promise<void>;
	applyMysql: (
		statements: string[],
	) => Promise<{ error?: { message: string } }>;
	runPostgres: (sql: string) => Promise<{ ok: boolean }>;
	runMysql: (sql: string) => Promise<{ ok: boolean }>;
}): Promise<DifferentialOutcome[]> => {
	const { schema, cases } = opts;
	const outcomes: DifferentialOutcome[] = [];
	for (const testCase of cases) {
		await opts.resetPostgres();
		await opts.resetMysql();
		const pg = await opts.applyPostgres(opts.statementsFor("postgres"));
		if (pg.error) throw new Error(`postgres DDL failed: ${pg.error.message}`);
		const my = await opts.applyMysql(opts.statementsFor("mysql"));
		if (my.error) throw new Error(`mysql DDL failed: ${my.error.message}`);

		const oracle = oracleVerdict(schema, testCase);
		const postgres = await liveVerdict(opts.runPostgres, "postgres", testCase);
		const mysql = await liveVerdict(opts.runMysql, "mysql", testCase);
		outcomes.push({
			case: testCase,
			verdicts: {
				plan: testCase.expected,
				oracle: oracle.verdict,
				postgres: postgres.verdict,
				mysql: mysql.verdict,
			},
			errors: {
				oracle: oracle.error,
				postgres: postgres.error,
				mysql: mysql.error,
			},
		});
	}
	return outcomes;
};

/** Returns one entry per disagreement, or an empty array when all four observers agree. */
export const differentialFailures = (
	outcome: DifferentialOutcome,
): string[] => {
	const { case: testCase, verdicts, errors } = outcome;
	const reference = testCase.expected;
	const failures: string[] = [];
	for (const observer of ["plan", "oracle", "postgres", "mysql"] as const) {
		const verdict = verdicts[observer];
		if (verdict === undefined) {
			failures.push(
				`  ${observer}: could not decide${errors[observer] ? ` — ${errors[observer]}` : ""}`,
			);
			continue;
		}
		if (verdict !== reference) {
			failures.push(`  ${observer}: ${verdict} (expected ${reference})`);
		}
	}
	return failures.map((line) => `${line}`).join("\n") ? failures : [];
};
