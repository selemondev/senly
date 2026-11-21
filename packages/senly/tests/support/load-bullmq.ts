import { loadBullmq } from "@/core/queue/bullmq";

// Trade-off: only senly test files load bullmq here, so the other packages' tests skip the import.
if (Bun.main.includes("/packages/senly/tests/")) {
	await loadBullmq();
}
