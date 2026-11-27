import type {
	PaymentAttemptSummary,
	PaymentIntentDetail,
} from "../../../../src/lanes/domain/contract";
import type { StatusTone } from "../../lib/domain-format";

export const PAYER_CLAIM_TEXT = "Claimed, not proven";

export const intentProviderCode = (
	detail: PaymentIntentDetail,
): string | null => {
	const callbackCode = detail.callbacks.find(
		(callback) => callback.providerCode !== null,
	)?.providerCode;
	return callbackCode ?? detail.intent.providerCode;
};

export const attemptStatusTone = (status: string): StatusTone => {
	const normalized = status.toUpperCase();
	if (normalized === "SUCCEEDED" || normalized === "SETTLED") return "positive";
	if (normalized === "FAILED" || normalized === "EXPIRED") return "negative";
	if (
		normalized === "PROCESSING" ||
		normalized === "PENDING" ||
		normalized === "SENT"
	) {
		return "info";
	}
	if (normalized === "REQUIRES_ACTION" || normalized === "NEEDS_REVIEW") {
		return "warning";
	}
	return "neutral";
};

export const payerMatchLabel = (
	payerMatchesSender: PaymentAttemptSummary["payerMatchesSender"],
): string | null =>
	payerMatchesSender === "claimed" ? PAYER_CLAIM_TEXT : null;

export const blockTimeDeltaText = (
	blockTime: string | null,
	attemptCreatedAt: string,
): string | null => {
	if (blockTime === null) return null;
	const blockMs = Date.parse(blockTime);
	const attemptMs = Date.parse(attemptCreatedAt);
	if (Number.isNaN(blockMs) || Number.isNaN(attemptMs)) return null;
	const diffSeconds = Math.round((blockMs - attemptMs) / 1000);
	const abs = Math.abs(diffSeconds);
	const sign = diffSeconds >= 0 ? "+" : "\u2212";
	if (abs < 60) return `${sign}${abs}s vs attempt creation`;
	const minutes = Math.floor(abs / 60);
	const rem = abs % 60;
	return `${sign}${minutes}m ${rem}s vs attempt creation`;
};
