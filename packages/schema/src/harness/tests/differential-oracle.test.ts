/**
 * Differential oracle — offline leg (plan vs in-memory model). No containers.
 *
 * The in-memory `SemanticOracle` reads ONLY the `SchemaIR` and predicts the
 * attack's accept/reject. This test asserts its prediction agrees with the
 * declared `expected` for every differential case. It is the fast catch: a
 * mis-declared expectation fails here in milliseconds instead of after two
 * container boots, and an oracle that disagrees with a plan the live suite has
 * proven correct is an oracle bug being caught before it can poison the live
 * leg.
 */
import { describe, expect, it } from "vitest";

import { oracleVerdict } from "@/harness/conformance/differential-runner";
import { buildTenantPayments } from "@/harness/conformance/tenant-payments";
import { TENANT_PAYMENT_DIFFERENTIAL_CASES } from "@/harness/conformance/tenant-payments-differential";

const schema = buildTenantPayments();

describe("differential oracle — plan vs in-memory model (offline)", () => {
	it("predicts every case exactly as the plan declares", () => {
		const failures: string[] = [];
		for (const testCase of TENANT_PAYMENT_DIFFERENTIAL_CASES) {
			const prediction = oracleVerdict(schema, testCase);
			if (prediction.verdict === undefined) {
				failures.push(
					`${testCase.name}: oracle could not decide${prediction.error ? ` — ${prediction.error}` : ""}`,
				);
				continue;
			}
			if (prediction.verdict !== testCase.expected) {
				failures.push(
					`${testCase.name}: oracle predicted ${prediction.verdict}, plan declares ${testCase.expected}`,
				);
			}
		}
		expect(failures, failures.join("\n")).toEqual([]);
	});

	it("has no case whose setup the oracle itself rejects (fixture hygiene)", () => {
		const failures: string[] = [];
		for (const testCase of TENANT_PAYMENT_DIFFERENTIAL_CASES) {
			const prediction = oracleVerdict(schema, testCase);
			if (
				prediction.verdict === "reject" &&
				prediction.error?.startsWith("setup rejected")
			) {
				failures.push(`${testCase.name}: ${prediction.error}`);
			}
		}
		expect(failures, failures.join("\n")).toEqual([]);
	});
});
