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

export const payoutNoticeTitle = (notice: PayoutNotice): string =>
	notice.kind === "outcome_unknown"
		? "Outcome unknown"
		: "Reconciliation pending";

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
