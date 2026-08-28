/**
 * Run one abstract case through the declared plan, semantic oracle, PostgreSQL,
 * and MySQL.
 *
 * The strongest of the conformance legs. A case is expressed ONCE as abstract
 * `Statement[]` (setup + one attack), and its acceptance is decided by four
 * independent observers:
 *
 *   1. the declared plan (`expected`);
 *   2. the in-memory `SemanticOracle`, reading only the `SchemaIR`;
 *   3. live PostgreSQL;
 *   4. live MySQL.
 *
 * The case passes only when all four agree on the attack's verdict. The plan is
 * the loudest catch: the oracle is deliberately derived from the declarative IR,
 * and the servers are the ground truth, so a plan that disagrees with the three
 * executable observers is a plan bug — the author mis-declared the intent. And
 * because the oracle shares no code with the SQL generators, an oracle that
 * agrees with the plan but is contradicted by both servers points at the *IR or
 * the generators* rather than at a shared SQL assumption (the classic "two
 * databases are wrong the same way" blind spot the differential exists to break).
 *
 * Abstraction is what both live renderings come from, so there is exactly one
 * description of each case. The same `Statement` that `SemanticOracle.apply`
 * interprets is handed to `renderStatement` for PostgreSQL and for MySQL — the
 * live half cannot drift away from the abstract half by hand-editing.
 */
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

/** The oracle's verdict for one case, from a fresh in-memory database. */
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

/** Render a case's setup+attack for one dialect, for feeding a live server. */
export const renderCase = (
	dialect: Dialect,
	testCase: DifferentialCase,
): string[] => [
	...testCase.setup.map((statement) => renderStatement(dialect, statement)),
	renderStatement(dialect, testCase.attack),
];

/**
 * The verdict a live server must return for the case. A failing setup aborts
 * and reports itself, so a fixture bug is never read as a passing case.
 */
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

/**
 * Decide one case four ways. The plan is `testCase.expected`; the oracle is the
 * in-memory model; the two live verdicts come from the supplied runners. Every
 * case runs on freshly reset + re-applied databases, so no case's data can leak
 * into the next (the same isolation `runLiveSemantics` enforces for the SQL
 * conformance leg).
 */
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

/**
 * Human-readable disagreement report for one outcome. Returns an empty array
 * when all four observers agree; otherwise one entry per disagreement.
 */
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
