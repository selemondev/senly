import type { QueryFn } from "@senly/schema/engine";
import { describe, expect, it } from "vitest";

import { runPendingSteps } from "../../src/migrations/run-steps";
import { paymentAttemptsBackfill } from "../../src/migrations/steps/2026-11-20-01-payment-attempts-backfill";

describe("runPendingSteps", () => {
	it("sends one query at a time on the migrate connection", async () => {
		let inFlight = 0;
		let mostInFlight = 0;
		const query: QueryFn = async (sql) => {
			inFlight += 1;
			mostInFlight = Math.max(mostInFlight, inFlight);
			await Promise.resolve();
			inFlight -= 1;
			if (sql.includes("information_schema.tables")) {
				return {
					rows: [{ total: sql.includes("'senly_migrations'") ? 0 : 1 }],
				};
			}
			return { rows: [{ total: 0 }] };
		};

		const applied = await runPendingSteps(
			{
				query,
				dialect: "postgres",
				steps: [paymentAttemptsBackfill],
				schemaTables: new Set(paymentAttemptsBackfill.tables),
				settings: { mpesaAccount: "174379" },
				rerun: "senly migrate",
			},
			"after_diff",
		);

		expect(applied).toEqual(["2026-11-20-01-payment-attempts-backfill"]);
		expect(mostInFlight).toBe(1);
	});
});
