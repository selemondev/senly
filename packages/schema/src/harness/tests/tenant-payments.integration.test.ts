/**
 * Tenant-scoped payment attempts — executable cross-dialect parity.
 *
 * The fixture from `tenant-payments.ts` is installed on PostgreSQL and MySQL,
 * and every `SemanticCase` runs against both. A case only passes when:
 *
 *   1. both targets give the SAME accept/reject for the same data;
 *   2. that agreement matches the declared `expected`.
 *
 * A disagreement is not a "failing case", it is a portability defect: the same
 * logical schema decided differently on the two servers. Assertion (1) is what
 * makes this a *conformance* test rather than two tests that happen to share
 * fixtures — if the MySQL generated-column emulation of a partial unique
 * silently let a duplicate through, the PostgreSQL side would reject and the
 * two would disagree.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { CaseOutcomes } from "@/harness/conformance/semantic-runner";
import { runLiveSemantics } from "@/harness/conformance/semantic-runner";
import {
	buildTenantPayments,
	TENANT_PAYMENT_CASES,
} from "@/harness/conformance/tenant-payments";
import { oracleUnavailableReason } from "@/harness/oracle/docker";
import type { MysqlOracle } from "@/harness/oracle/mysql";
import { startMysql } from "@/harness/oracle/mysql";
import type { PostgresOracle } from "@/harness/oracle/postgres";
import { startPostgres } from "@/harness/oracle/postgres";

const skip = oracleUnavailableReason();

let postgres: PostgresOracle;
let mysql: MysqlOracle;
let outcomes: CaseOutcomes[];

beforeAll(async () => {
	if (skip) return;
	[postgres, mysql] = await Promise.all([startPostgres(), startMysql()]);
	outcomes = await runLiveSemantics({
		postgres,
		mysql,
		schema: buildTenantPayments(),
		cases: [...TENANT_PAYMENT_CASES],
	});
}, 600_000);

afterAll(async () => {
	await Promise.all([postgres?.teardown(), mysql?.teardown()]);
});

describe.skipIf(skip !== undefined)(
	"tenant payment attempts — live cross-dialect parity",
	() => {
		it("runs every case on both live servers and they must agree", () => {
			expect(postgres, "PostgreSQL 18 must be running").toBeDefined();
			expect(mysql, "MySQL 9.7 must be running").toBeDefined();
			expect(outcomes).toHaveLength(TENANT_PAYMENT_CASES.length);

			const failures: string[] = [];
			for (const outcome of outcomes) {
				failures.push(...assertCase(outcome));
			}
			expect(failures, failures.join("\n\n")).toEqual([]);
		});
	},
);

function assertCase(outcome: CaseOutcomes): string[] {
	const { case: testCase, postgres: pg, mysql: my } = outcome;
	const failures: string[] = [];

	const pgResult = pg.setupFailure?.result ?? pg.result;
	const myResult = my.setupFailure?.result ?? my.result;

	const pgDecided = !pgResult.ok ? "reject" : "accept";
	const myDecided = !myResult.ok ? "reject" : "accept";

	if (pgDecided !== myDecided) {
		failures.push(
			[
				`PORTABILITY FAILURE — the two databases disagree on the same data.`,
				`  ${testCase.name}`,
				`  postgres: ${pgDecided}${pgResult.ok ? "" : ` (${pgResult.sqlstate} ${pgResult.message})`}`,
				`  mysql:    ${myDecided}${myResult.ok ? "" : ` (${myResult.sqlstate} ${myResult.message})`}`,
				``,
				`  operation: ${testCase.operation}`,
				pg.setupFailure
					? `  postgres setup failed: ${pg.setupFailure.statement} → ${pg.setupFailure.result.message}`
					: "",
				my.setupFailure
					? `  mysql setup failed: ${my.setupFailure.statement} → ${my.setupFailure.result.message}`
					: "",
			].join("\n"),
		);
		return failures;
	}

	for (const [target, label] of [
		["postgres", "PostgreSQL"],
		["mysql", "MySQL"],
	] as const) {
		const dialectResult = target === "postgres" ? pg : my;
		if (dialectResult.setupFailure) {
			failures.push(
				[
					`SETUP FAILED on ${label} — the fixture, not the schema.`,
					`  case: ${testCase.name}`,
					`  setup: ${dialectResult.setupFailure.statement}`,
					`  → ${dialectResult.setupFailure.result.sqlstate} ${dialectResult.setupFailure.result.message}`,
				].join("\n"),
			);
			continue;
		}
		const decided = dialectResult.result.ok ? "accept" : "reject";
		if (decided !== testCase.expected) {
			failures.push(
				[
					`EXPECTATION MISMATCH on ${label}.`,
					`  case: ${testCase.name}`,
					`  expected: ${testCase.expected}`,
					`  actual:   ${decided}`,
					`  operation: ${testCase.operation}`,
					`  ${dialectResult.result.ok ? "" : `${dialectResult.result.sqlstate} ${dialectResult.result.message}`}`,
					``,
					"  If this fails, the schema or the declared expectation is wrong —",
					"  fix the right layer, do not relax the expectation.",
				].join("\n"),
			);
		}
	}
	return failures;
}
