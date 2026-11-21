import { afterEach, expect } from "vitest";

import { runCaseEndChecks } from "./case-invariants";

afterEach(async () => {
	await runCaseEndChecks(
		expect.getState().currentTestName ?? "an unnamed test",
	);
});
