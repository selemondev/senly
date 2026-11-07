import { createWorkerLog } from "@senly/logger";

import type { Violation } from "@/core/invariants";

export const reportLedgerConservation = (
	findings: Violation[],
	jobId: string | null,
): number => {
	const queue = { queueName: "payment", jobId, workerName: "payment-worker" };
	const skipped = findings.filter((finding) => finding.severity === "WARNING");
	const violations = findings.filter(
		(finding) => finding.severity !== "WARNING",
	);
	if (skipped.length > 0) {
		createWorkerLog({ queue }).warn(
			"Ledger reconciliation skipped: totals moved on every re-read",
			{ ledger: { skipped } },
		);
	}
	if (violations.length > 0) {
		createWorkerLog({ queue, outcome: "degraded" }).error(
			new Error(
				`Ledger conservation violated: ${violations.length} finding(s)`,
			),
			{ ledger: { violations } },
		);
	}
	return violations.length;
};
