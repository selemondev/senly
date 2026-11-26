import { createHash } from "node:crypto";

import { createWorkerLog } from "@senly/logger";
import { EventsEnum } from "@senly/shared";

import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { now } from "@/core/context/clock";
import { runWithTransaction } from "@/core/context/transaction";
import type { Violation } from "@/core/invariants";
import type { LedgerFindingInput, PaymentContext } from "@/core/types/context";

const IDENTITY_FIELDS = [
	"entryGroupId",
	"paymentIntentId",
	"providerEventId",
	"check",
] as const;

export const ledgerFindingKey = (violation: Violation): string => {
	const { currency, basis, invoiceId } = violation.evidence;
	const identity = [
		...IDENTITY_FIELDS.map((field) => String(violation.evidence[field] ?? "")),
		...(currency === undefined ? [] : [String(currency)]),
		...(basis === undefined ? [] : [String(basis)]),
		...(invoiceId === undefined ? [] : [String(invoiceId)]),
	];
	const digest = createHash("sha256")
		.update(JSON.stringify([violation.invariant, violation.detail, identity]))
		.digest("hex");
	return `${violation.invariant}:${digest.slice(0, 32)}`;
};

export const toLedgerFindingInputs = (
	violations: Violation[],
): LedgerFindingInput[] => {
	const byKey = new Map<string, LedgerFindingInput>();
	for (const violation of violations) {
		if (violation.severity === "WARNING") continue;
		const key = ledgerFindingKey(violation);
		if (byKey.has(key)) continue;
		byKey.set(key, {
			finding_key: key,
			invariant: violation.invariant,
			severity: violation.severity,
			detail: violation.detail,
			evidence: violation.evidence,
		});
	}
	return [...byKey.values()];
};

const uncheckedInvariants = (violations: Violation[]): string[] =>
	violations.flatMap((violation) =>
		violation.invariant === "RECONCILIATION_UNSTABLE"
			? [String(violation.evidence.check)]
			: [],
	);

export const recordLedgerFindings = async (
	context: PaymentContext & { requestId?: string },
	violations: Violation[],
	jobId: string | null,
): Promise<{ detected: number; resolved: number }> => {
	const { internalAdapter } = context;
	try {
		const result = await runWithTransaction(context.adapter, async () => {
			const recorded = await internalAdapter.recordLedgerFindings(
				toLedgerFindingInputs(violations),
				{ at: now(), unchecked: uncheckedInvariants(violations) },
			);
			const events = [];
			for (const finding of recorded.detected) {
				events.push(
					await internalAdapter.createEvent({
						type: EventsEnum.LEDGER_FINDING_DETECTED,
						data: { ledger_finding: finding },
						object_type: "ledger_finding",
						object_id: finding.id,
						api_version: context.version,
						request_id: context.requestId,
						idempotency_key: `ledger_finding:${finding.id}:${finding.detected_at}`,
					}),
				);
			}
			return { events, resolved: recorded.resolved };
		});
		for (const event of result.events) {
			await runPostCommitEffects(
				{ context },
				{ event, scope: EventsEnum.LEDGER_FINDING_DETECTED },
			);
		}
		return { detected: result.events.length, resolved: result.resolved };
	} catch (error) {
		createWorkerLog({
			queue: { queueName: "payment", jobId, workerName: "payment-worker" },
			outcome: "failed",
		}).error(error instanceof Error ? error : new Error(String(error)), {
			ledger: { recording: "findings" },
		});
		return { detected: 0, resolved: 0 };
	}
};
