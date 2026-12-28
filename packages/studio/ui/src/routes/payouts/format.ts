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

export const hasNewBalanceReport = (
	readAt: string | null,
	wait: { since: string | null; requestedAt: string },
) =>
	readAt !== null &&
	Date.parse(readAt) >= Date.parse(wait.requestedAt) &&
	(wait.since === null || Date.parse(readAt) > Date.parse(wait.since));

export const payoutAccountsOf = (
	snapshot: AccountBalanceSnapshot,
): AccountBalanceSnapshot["accounts"] => snapshot.accounts;

export const isPayoutOutcomeUnknown = (payout: {
	sendStatus?: string | null;
	notices?: ReadonlyArray<PayoutNotice>;
}): boolean =>
	payout.sendStatus === "outcome_unknown" ||
	(payout.notices?.some((notice) => notice.kind === "outcome_unknown") ??
		false);

export const PAYOUT_NOTICE_TITLES: Record<PayoutNotice["kind"], string> = {
	outcome_unknown: "Payout status unknown",
	reconciliation_pending: "Reconciliation pending",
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

export const processDisabledReason = (
	status: PayoutStatus,
	outcomeUnknown = false,
): string | null => {
	if (outcomeUnknown) {
		return "the start outcome is unknown, so this payout cannot be sent again";
	}
	switch (status) {
		case "PENDING":
			return null;
		case "PROCESSING":
			return "the provider is already processing this payout";
		case "SUCCEEDED":
			return "this payout already succeeded";
		case "FAILED":
			return "a failed payout cannot be processed again, create a new payout";
		case "CANCELED":
			return "this payout was canceled";
	}
};

export const cancelDisabledReason = (
	status: PayoutStatus,
	outcomeUnknown = false,
): string | null => {
	if (outcomeUnknown) {
		return "reconcile the unknown start outcome before canceling";
	}
	switch (status) {
		case "PENDING":
		case "FAILED":
			return null;
		case "PROCESSING":
			return "the provider is already processing this payout";
		case "SUCCEEDED":
			return "this payout already succeeded";
		case "CANCELED":
			return "this payout is already canceled";
	}
};
