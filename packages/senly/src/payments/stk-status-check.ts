import { PaymentIntentStatus } from "@senly/shared";

import type { PaymentIntentResponse } from "@/core/schemas";

import {
	currentStkAttempt,
	currentPromptRound,
	readAttemptRound,
	stkSendPhase,
	type AttemptRoundReader,
} from "./attempts/attempt-rounds";

export const STK_STATUS_CHECK_RETRY_AFTER_MS = 60 * 60_000;

export const hasStkStatusCheckEnded = async (
	reader: AttemptRoundReader,
	intent: Pick<PaymentIntentResponse, "id" | "status" | "last_error">,
	nowMs: number,
) => {
	if (intent.status !== PaymentIntentStatus.PROCESSING || !intent.last_error) {
		return false;
	}
	const endedAt = Date.parse(intent.last_error.timestamp);
	if (
		Number.isNaN(endedAt) ||
		nowMs - endedAt < STK_STATUS_CHECK_RETRY_AFTER_MS
	) {
		return false;
	}
	const round = await readAttemptRound(reader, intent.id);
	const promptSentAt = currentStkAttempt(round)?.sent_at;
	return (
		stkSendPhase(round, currentPromptRound(round)) === "prompt_stored" &&
		!(promptSentAt && endedAt < promptSentAt.getTime())
	);
};
