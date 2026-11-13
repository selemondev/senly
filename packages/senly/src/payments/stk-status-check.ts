import { PaymentIntentStatus } from "@senly/shared";

import type { PaymentIntentResponse } from "@/core/schemas";

import {
	initiationAttempt,
	providerMetadataRecord,
	stkAttemptState,
} from "./initiation-attempt";
import { whenSendStateUnreadable } from "./send-state";

export const STK_STATUS_CHECK_RETRY_AFTER_MS = 60 * 60_000;

export const hasStkStatusCheckEnded = (
	intent: Pick<
		PaymentIntentResponse,
		"status" | "last_error" | "provider_metadata" | "provider_transaction_id"
	>,
	nowMs: number,
) => {
	if (
		intent.status !== PaymentIntentStatus.PROCESSING ||
		!intent.last_error ||
		whenSendStateUnreadable("unreadable", () =>
			stkAttemptState(intent, initiationAttempt(intent)),
		) !== "prompt_stored"
	) {
		return false;
	}
	const endedAt = Date.parse(intent.last_error.timestamp);
	if (Number.isNaN(endedAt)) return false;
	const promptSentAt = providerMetadataRecord(intent).prompt_sent_at;
	if (typeof promptSentAt === "string" && endedAt < Date.parse(promptSentAt)) {
		return false;
	}
	return nowMs - endedAt >= STK_STATUS_CHECK_RETRY_AFTER_MS;
};
