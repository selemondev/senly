import { flushRuntimeLogs, initRuntimeLogger } from "@senly/logger";
import { subscribeToLogs } from "@senly/logger/stream";
import { describe, expect, it } from "vitest";

import type { Violation } from "@/core/invariants";
import { reportLedgerConservation } from "@/core/queue/workers/ledger-conservation-log";

const capture = async (run: () => number) => {
	await initRuntimeLogger("ledger-conservation-log-test", { silent: true });
	const events: Record<string, any>[] = [];
	const unsubscribe = subscribeToLogs((event) => {
		events.push(event as Record<string, any>);
	});
	let counted: number;
	try {
		counted = run();
		await flushRuntimeLogs();
	} finally {
		unsubscribe();
	}
	return { counted, events: events.filter((event) => event.queue) };
};

const unstable: Violation = {
	invariant: "RECONCILIATION_UNSTABLE",
	severity: "WARNING",
	detail: "totals changed on every re-read; the check did not run",
	evidence: { check: "I9_REFUNDS_POSTED", attempts: 3 },
};

const doubled: Violation = {
	invariant: "I9_REFUNDS_POSTED",
	severity: "CRITICAL",
	detail: "succeeded refunds and refund postings disagree",
	evidence: { refundedOperational: 1_000, refundedPosted: 2_000 },
};

describe("reportLedgerConservation", () => {
	it("warns about a skipped check without reporting a violation", async () => {
		const { counted, events } = await capture(() =>
			reportLedgerConservation([unstable], "job_1"),
		);

		expect(counted).toBe(0);
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({
			level: "warn",
			ledger: { skipped: [unstable] },
		});
		expect(events[0]?.requestLogs[0]?.message).toBe(
			"Ledger reconciliation skipped: totals moved on every re-read",
		);
	});

	it("logs violations as an error and skipped checks as a warning, counting only violations", async () => {
		const { counted, events } = await capture(() =>
			reportLedgerConservation([unstable, doubled], "job_2"),
		);

		expect(counted).toBe(1);
		expect(events).toHaveLength(2);
		expect(events.find((event) => event.level === "warn")).toMatchObject({
			ledger: { skipped: [unstable] },
		});
		const error = events.find((event) => event.level === "error");
		expect(error).toMatchObject({
			outcome: "degraded",
			ledger: { violations: [doubled] },
		});
		expect(error?.error.message).toBe(
			"Ledger conservation violated: 1 finding(s)",
		);
	});

	it("logs nothing for a clean ledger", async () => {
		const { counted, events } = await capture(() =>
			reportLedgerConservation([], "job_3"),
		);

		expect(counted).toBe(0);
		expect(events).toEqual([]);
	});
});
