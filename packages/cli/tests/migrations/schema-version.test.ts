import { describe, expect, it } from "vitest";

import { SENLY_SCHEMA_VERSION } from "@/core/db/schema";

import { MIGRATION_STEPS } from "../../src/migrations/steps";

describe("the schema version", () => {
	it("is the id of the last step senly migrate runs, or null with no step, so a migrated database starts this build", () => {
		expect(
			MIGRATION_STEPS.map((step) => step.id)
				.toSorted()
				.at(-1) ?? null,
		).toBe(SENLY_SCHEMA_VERSION);
	});
});
