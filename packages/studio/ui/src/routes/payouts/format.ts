import { PAYOUT_FLOAT_ACCOUNT } from "../../../../src/lanes/domain/contract";
import type {
	AccountBalanceSnapshot,
	PayoutNotice,
	PayoutStatus,
	PayoutSummary,
} from "../../../../src/lanes/domain/contract";
import { formatMoney } from "../../lib/domain-format";
import type { StatusTone } from "../../lib/domain-format";

export const PAYOUT_STATUS_LABELS: Record<PayoutStatus, string> = {
	PENDING: "Pending",
	PROCESSING: "Processing",
	SUCCEEDED: "Succeeded",
	FAILED: "Failed",
	CANCELED: "Canceled",
};

export const PAYOUT_STATUS_TONES: Record<PayoutStatus, StatusTone> = {
	PENDING: "warning",
	PROCESSING: "info",
	SUCCEEDED: "positive",
	FAILED: "negative",
	CANCELED: "neutral",
};

export const payoutAmount = (
	payout: Pick<PayoutSummary, "amount" | "currency">,
): string => formatMoney(payout.amount, payout.currency);

export const payoutFloatOf = (
	snapshot: AccountBalanceSnapshot,
): AccountBalanceSnapshot["accounts"][number] | null =>
	snapshot.accounts.find((account) => account.name === PAYOUT_FLOAT_ACCOUNT) ??
	null;

const RECONCILIATION_REASON_COPY: Record<string, string> = {
	payout_result_not_received:
		"M-PESA has not reported the final result of this payout. The status changes once the result arrives.",
	payout_succeeded_after_cancel:
		"M-PESA paid this payout after it was canceled. Check the receipt in the M-PESA portal before paying this customer again.",
	payout_amount_mismatch:
		"M-PESA reported a different amount than this payout. Compare the receipt in the M-PESA portal with the amount above.",
	payout_result_unapplied:
		"M-PESA reported a result that could not be applied to this payout. Check the receipt in the M-PESA portal.",
};

const RECONCILIATION_FALLBACK_COPY =
	"This payout needs review before its status can be trusted. Check the receipt in the M-PESA portal.";

const OUTCOME_UNKNOWN_COPY =
	"M-PESA may or may not have received this payout request. Check the M-PESA portal for a receipt before paying this customer again.";

export const payoutNoticeCopy = (
	notice: PayoutNotice,
): { title: string; body: string } =>
	notice.kind === "outcome_unknown"
		? { title: "Outcome unknown", body: OUTCOME_UNKNOWN_COPY }
		: {
				title: "Reconciliation pending",
				body:
					(notice.reason === null
						? undefined
						: RECONCILIATION_REASON_COPY[notice.reason]) ??
					RECONCILIATION_FALLBACK_COPY,
			};

export type PayoutTimelineEntry = {
	id: "created" | "succeeded" | "failed" | "canceled";
	label: string;
	iso: string;
};

export const payoutTimeline = (payout: {
	createdAt: string;
	succeededAt: string | null;
	failedAt: string | null;
	canceledAt: string | null;
}): PayoutTimelineEntry[] => {
	const entries: PayoutTimelineEntry[] = [
		{ id: "created", label: "Created", iso: payout.createdAt },
	];
	if (payout.failedAt !== null) {
		entries.push({ id: "failed", label: "Failed", iso: payout.failedAt });
	}
	if (payout.succeededAt !== null) {
		entries.push({
			id: "succeeded",
			label: "Succeeded",
			iso: payout.succeededAt,
		});
	}
	if (payout.canceledAt !== null) {
		entries.push({
			id: "canceled",
			label: "Canceled",
			iso: payout.canceledAt,
		});
	}
	return entries.sort((a, b) => a.iso.localeCompare(b.iso));
};

export const processDisabledReason = (status: PayoutStatus): string | null => {
	switch (status) {
		case "PENDING":
			return null;
		case "PROCESSING":
			return "M-PESA is already processing this payout";
		case "SUCCEEDED":
			return "this payout already succeeded";
		case "FAILED":
			return "a failed payout cannot be processed again, create a new payout";
		case "CANCELED":
			return "this payout was canceled";
	}
};

export const cancelDisabledReason = (status: PayoutStatus): string | null => {
	switch (status) {
		case "PENDING":
		case "FAILED":
			return null;
		case "PROCESSING":
			return "M-PESA is already processing this payout";
		case "SUCCEEDED":
			return "this payout already succeeded";
		case "CANCELED":
			return "this payout is already canceled";
	}
};
