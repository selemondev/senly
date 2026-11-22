import type { QueryFn } from "@senly/schema/engine";
import { describe, expect, it } from "vitest";

import { runPendingSteps } from "../../src/migrations/run-steps";
import { LOWERCASE_EMAILS_STEP } from "../support/migration-steps";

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
			return { rows: [{ total: 1 }] };
		};

		const applied = await runPendingSteps(
			{
				query,
				dialect: "postgres",
				steps: [LOWERCASE_EMAILS_STEP],
				schemaTables: new Set(LOWERCASE_EMAILS_STEP.tables),
				rerun: "senly migrate",
			},
			"after_diff",
		);

		expect(applied).toEqual(["2099-01-01-01-lowercase-customer-emails"]);
		expect(mostInFlight).toBe(1);
	});
});
