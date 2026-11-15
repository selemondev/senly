import type {
	ProviderCallbackKind,
	ProviderCallbackOutcome,
} from "../../../../src/lanes/domain/contract";

const OUTCOME_SENTENCES: Record<ProviderCallbackOutcome, string> = {
	received: "Senly stored the callback and queued it for processing.",
	processed: "Senly processed the callback.",
	duplicate: "Senly had already handled this callback and made no changes.",
	unmatched: "Senly found no record for this callback and made no changes.",
	refused: "Senly refused the callback and made no changes.",
	dropped: "Senly could not queue the callback and made no changes.",
	failed: "The handler raised an error while processing the callback.",
	interim_result:
		"M-PESA sent an interim result. Senly waits for the final result.",
};

const OUTCOME_CODE_SENTENCES: Record<string, string> = {
	unknown_checkout_request: "No payment intent has this CheckoutRequestID.",
	unknown_originator_conversation:
		"No refund or payout has this OriginatorConversationID.",
	conversation_mismatch:
		"The ConversationID in the callback differs from the one stored on the record.",
	merchant_request_mismatch:
		"The MerchantRequestID in the callback differs from the one stored on the payment intent.",
	short_code_mismatch:
		"The shortcode in the callback differs from the configured shortcode.",
	transaction_status_not_allowed:
		"A Transaction Status result is not expected for this record.",
	conflicting_confirmations:
		"Another confirmation with the same receipt number carries different details.",
	c2b_conflicting_confirmations:
		"Another confirmation with the same receipt number carries different details.",
	verification_unavailable:
		"M-PESA could not confirm this payment when Senly asked.",
	verification_exhausted:
		"M-PESA did not confirm this payment before the verification attempts ran out.",
	provider_disagrees:
		"M-PESA's own records disagree with the details in this callback.",
	payer_phone_missing: "The callback carries no payer phone number.",
	queue_unavailable: "The job queue was unavailable.",
	internal_error: "Senly hit an internal error while handling the callback.",
	timeout: "M-PESA reported a timeout instead of a result.",
	amount_mismatch:
		"The amount in the callback differs from the payment intent amount.",
	phone_mismatch:
		"The payer phone in the callback differs from the one on the payment intent.",
	reversal_claimed_by_another_refund:
		"Another refund had already claimed this reversal.",
	reversal_result_unapplied:
		"The reversal result could not be applied to its refund.",
	payout_result_unapplied:
		"The payout result could not be applied to its payout.",
};

const INTERIM_CODE = /^result_type_(\d+)$/;

export const callbackOutcomeCodeSentence = (
	code: string | null,
): string | null => {
	if (code === null) return null;
	if (Object.hasOwn(OUTCOME_CODE_SENTENCES, code)) {
		return OUTCOME_CODE_SENTENCES[code] ?? null;
	}
	const interim = INTERIM_CODE.exec(code);
	if (interim !== null) {
		return `M-PESA sent result type ${interim[1]}, which is not the final result.`;
	}
	return null;
};

export type CallbackHandlingInput = {
	kind: ProviderCallbackKind;
	outcome: ProviderCallbackOutcome;
	outcomeCode: string | null;
	httpStatus: number | null;
	durationMs: number | null;
};

export type CallbackHandling = {
	headline: string;
	reason: string | null;
	nothingChanged: boolean;
};

const NO_CHANGE: ReadonlySet<ProviderCallbackOutcome> = new Set([
	"duplicate",
	"unmatched",
	"refused",
	"dropped",
	"failed",
]);

export const callbackHandling = (
	callback: CallbackHandlingInput,
): CallbackHandling => {
	const nothingChanged = NO_CHANGE.has(callback.outcome);
	const reason = callbackOutcomeCodeSentence(callback.outcomeCode);
	return {
		headline: OUTCOME_SENTENCES[callback.outcome],
		reason:
			reason ??
			(nothingChanged && callback.outcomeCode !== null
				? `Reason code: ${callback.outcomeCode}.`
				: null),
		nothingChanged,
	};
};
