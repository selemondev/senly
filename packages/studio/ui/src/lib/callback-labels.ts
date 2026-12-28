import type { ProviderCallbackOutcome } from "../../../src/lanes/domain/contract";
import type { StatusTone } from "./domain-format";
import { sentenceCase } from "./domain-labels";
export const callbackKindLabel = (kind: string): string => sentenceCase(kind);

export const CALLBACK_CORRELATION_LABEL = "Provider reference";

export const CALLBACK_OUTCOME_LABELS: Record<ProviderCallbackOutcome, string> =
	{
		received: "Awaiting handler",
		processed: "Processed",
		duplicate: "Duplicate ignored",
		unmatched: "Unmatched",
		refused: "Refused",
		dropped: "Dropped",
		failed: "Handler error",
		interim_result: "Interim result",
	};

export const CALLBACK_OUTCOME_TONES: Record<
	ProviderCallbackOutcome,
	StatusTone
> = {
	received: "neutral",
	processed: "positive",
	duplicate: "neutral",
	unmatched: "warning",
	refused: "negative",
	dropped: "warning",
	failed: "negative",
	interim_result: "neutral",
};
