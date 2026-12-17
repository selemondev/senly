// Offline leg: catches a mis-declared expectation in milliseconds, before any container boots.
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
