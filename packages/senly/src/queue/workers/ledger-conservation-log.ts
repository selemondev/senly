import { createWorkerLog } from "@senly/logger";

import type { Violation } from "@/core/invariants";

export const reportLedgerConservation = (
	violations: Violation[],
	jobId: string | null,
): number => {
	if (violations.length > 0) {
		createWorkerLog({
			queue: { queueName: "payment", jobId, workerName: "payment-worker" },
			outcome: "degraded",
		}).error(
			new Error(
				`Ledger conservation violated: ${violations.length} finding(s)`,
			),
			{
				ledger: {
					violations: violations.map((violation) => ({
						invariant: violation.invariant,
						severity: violation.severity,
						detail: violation.detail,
						evidence: violation.evidence,
					})),
				},
			},
		);
	}
	return violations.length;
};
