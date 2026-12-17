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

const DELTA_UNITS = [
	["d", 86_400],
	["h", 3_600],
	["m", 60],
	["s", 1],
] as const;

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
	const lead = DELTA_UNITS.findIndex(([, size]) => abs >= size);
	if (lead === -1) return `${sign}0s vs attempt creation`;
	const [unit, size] = DELTA_UNITS[lead] ?? ["s", 1];
	const next = DELTA_UNITS[lead + 1];
	const head = `${sign}${Math.floor(abs / size)}${unit}`;
	const tail =
		next === undefined
			? ""
			: ` ${Math.floor((abs % size) / next[1])}${next[0]}`;
	return `${head}${tail} vs attempt creation`;
};
