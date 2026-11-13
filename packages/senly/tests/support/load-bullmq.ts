import { expect } from "vitest";

import { loadBullmq } from "@/core/queue/bullmq";

// Trade-off: only senly test files load bullmq here, so the other packages' tests skip the import.
if (expect.getState().testPath?.includes("/packages/senly/tests/")) {
	await loadBullmq();
}
