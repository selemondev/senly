import { flushRuntimeLogs, initRuntimeLogger } from "@senly/logger";
import { type LogStreamListener, subscribeToLogs } from "@senly/logger/stream";
import { describe, expect, it } from "vitest";

import type { Violation } from "@/core/invariants";
import { reportLedgerConservation } from "@/core/queue/workers/ledger-conservation-log";

type LoggedEvent = Parameters<LogStreamListener>[0];

const capture = async (run: () => number) => {
	await initRuntimeLogger("ledger-conservation-log-test", { silent: true });
	const events: LoggedEvent[] = [];
	const unsubscribe = subscribeToLogs((event) => {
		events.push(event);
	});
	let counted: number;
	try {
		counted = run();
		await flushRuntimeLogs();
	} finally {
		unsubscribe();
	}
	return { counted, events: events.filter((event) => Boolean(event.queue)) };
};

const doubled: Violation = {
	invariant: "I9_REFUNDS_POSTED",
	severity: "CRITICAL",
	detail: "succeeded refunds and refund postings disagree",
	evidence: { refundedOperational: 1_000, refundedPosted: 2_000 },
};

describe("reportLedgerConservation", () => {
	it("logs violations as an error, counting each one", async () => {
		const { counted, events } = await capture(() =>
			reportLedgerConservation([doubled], "job_2"),
		);

		expect(counted).toBe(1);
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({
			level: "error",
			outcome: "degraded",
			ledger: { violations: [doubled] },
		});
		expect(events[0]).toHaveProperty(
			"error.message",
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
