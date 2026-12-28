import { describe, test } from "vitest";

import { darajaConformanceCases } from "@/test-support/mpesa/conformance";

describe("Configured M-PESA provider conformance", () => {
	for (const entry of darajaConformanceCases())
		test(entry.name, entry.run, 60_000);
});
