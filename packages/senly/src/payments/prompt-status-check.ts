import { PaymentIntentStatus } from "@senly/shared";

import type { PaymentIntentResponse } from "@/core/schemas";
import { lastErrorSchema } from "@/core/schemas/versions/2026-11-26/api/payment-intent.schema";

import {
	currentPromptAttempt,
	currentPromptRound,
	readAttemptRound,
	promptSendPhase,
	type AttemptRoundReader,
} from "./attempts/attempt-rounds";

export const PROMPT_STATUS_CHECK_RETRY_AFTER_MS = 60 * 60_000;

export const hasPromptStatusCheckEnded = async (
	reader: AttemptRoundReader,
	intent: Pick<PaymentIntentResponse, "id" | "status">,
	nowMs: number,
) => {
	if (intent.status !== PaymentIntentStatus.PROCESSING) return false;
	const round = await readAttemptRound(reader, intent.id);
	const attempt = currentPromptAttempt(round);
	const lastError = lastErrorSchema.safeParse(attempt?.last_error);
	if (!lastError.success) return false;
	const endedAt = Date.parse(lastError.data.timestamp);
	if (
		Number.isNaN(endedAt) ||
		nowMs - endedAt < PROMPT_STATUS_CHECK_RETRY_AFTER_MS
	) {
		return false;
	}
	const promptSentAt = attempt?.sent_at;
	return (
		promptSendPhase(round, currentPromptRound(round)) === "prompt_stored" &&
		!(promptSentAt && endedAt < promptSentAt.getTime())
	);
};
