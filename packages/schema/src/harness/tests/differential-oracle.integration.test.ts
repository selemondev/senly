/**
 * Differential oracle — live leg. The strongest conformance assertion.
 *
 * Every differential case is decided FOUR ways: the declared plan, the
 * in-memory `SemanticOracle` (IR only), live PostgreSQL, and live MySQL. A case
 * passes only when all four agree. The same abstract `Statement` is interpreted
 * by the oracle and rendered for both servers — there is no hand-maintained SQL
 * to drift.
 *
 * A failure means one of four things, in increasing severity:
 *   - a mis-declared `expected` (plan disagrees with the three executable
 *     observers) — the fixture, not the compiler;
 *   - an oracle bug (oracle disagrees with plan + both servers) — the model,
 *     not the compiler;
 *   - a real portability defect (both servers disagree, or agree with the plan
 *     but not each other) — the compiler, and the reason this leg exists;
 *   - the schema install failed — the fixture's DDL, not a semantic disagreement.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { generateSQL } from "@/engine/generators/sql";
import { generateTriggers } from "@/engine/generators/triggers";
import type { DifferentialOutcome } from "@/harness/conformance/differential-runner";
import { runDifferential } from "@/harness/conformance/differential-runner";
import { buildTenantPayments } from "@/harness/conformance/tenant-payments";
import { TENANT_PAYMENT_DIFFERENTIAL_CASES } from "@/harness/conformance/tenant-payments-differential";
import { oracleUnavailableReason } from "@/harness/oracle/docker";
import type { MysqlOracle } from "@/harness/oracle/mysql";
import { applyMysql, runMysql, startMysql } from "@/harness/oracle/mysql";
import type { PostgresOracle } from "@/harness/oracle/postgres";
import {
	applyPostgres,
	runPostgres,
	startPostgres,
} from "@/harness/oracle/postgres";

const skip = oracleUnavailableReason();

let postgres: PostgresOracle;
let mysql: MysqlOracle;
let outcomes: DifferentialOutcome[];

beforeAll(async () => {
	if (skip) return;
	[postgres, mysql] = await Promise.all([startPostgres(), startMysql()]);

	const schema = buildTenantPayments();
	const statementsFor = (dialect: "postgres" | "mysql"): string[] => [
		...generateSQL({ dialect, schema }).sql,
		...generateTriggers({ dialect, schema }).sql,
	];

	outcomes = await runDifferential({
		schema,
		cases: [...TENANT_PAYMENT_DIFFERENTIAL_CASES],
		statementsFor,
		resetPostgres: () => postgres.reset(),
		applyPostgres: (statements) => applyPostgres(postgres, statements),
		resetMysql: () => mysql.reset(),
		applyMysql: (statements) => applyMysql(mysql, statements),
		runPostgres: (sql) => runPostgres(postgres, sql),
		runMysql: (sql) => runMysql(mysql, sql),
	});
}, 600_000);

afterAll(async () => {
	await Promise.all([postgres?.teardown(), mysql?.teardown()]);
});

describe.skipIf(skip !== undefined)(
	"differential oracle — plan vs in-memory model vs live PostgreSQL vs live MySQL",
	() => {
		it("decides every case identically across all four observers", () => {
			expect(postgres, "PostgreSQL must be running").toBeDefined();
			expect(mysql, "MySQL must be running").toBeDefined();
			expect(outcomes).toHaveLength(TENANT_PAYMENT_DIFFERENTIAL_CASES.length);

			const failures: string[] = [];
			for (const outcome of outcomes) {
				const { case: testCase, verdicts, errors } = outcome;
				const reference = testCase.expected;

				// Each observer must have decided, and agreed with the plan.
				for (const observer of [
					"plan",
					"oracle",
					"postgres",
					"mysql",
				] as const) {
					const verdict = verdicts[observer];
					if (verdict === undefined) {
						failures.push(
							`${testCase.name}: ${observer} could not decide${errors[observer] ? ` — ${errors[observer]}` : ""}`,
						);
						continue;
					}
					if (verdict !== reference) {
						failures.push(
							`${testCase.name}: ${observer} decided ${verdict}, plan declares ${reference}`,
						);
					}
				}
			}
			expect(failures, failures.join("\n")).toEqual([]);
		});
	},
);
