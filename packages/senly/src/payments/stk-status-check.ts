import { PaymentIntentStatus } from "@senly/shared";

import type { PaymentIntentResponse } from "@/core/schemas";

import {
	currentStkAttempt,
	currentStkRound,
	readStkRound,
	stkSendPhase,
	type StkRoundReader,
} from "./attempts/stk-attempts";

export const STK_STATUS_CHECK_RETRY_AFTER_MS = 60 * 60_000;

export const hasStkStatusCheckEnded = async (
	reader: StkRoundReader,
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
	const round = await readStkRound(reader, intent.id);
	const promptSentAt = currentStkAttempt(round)?.sent_at;
	return (
		stkSendPhase(round, currentStkRound(round)) === "prompt_stored" &&
		!(promptSentAt && endedAt < promptSentAt.getTime())
	);
};
