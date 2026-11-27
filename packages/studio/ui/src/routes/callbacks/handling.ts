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
		"The provider sent an interim result. Senly waits for the final result.",
};

const OUTCOME_CODE_SENTENCES: Record<string, string> = {
	unknown_request: "No payment intent matches this provider request reference.",
	unknown_conversation: "No refund or payout matches this callback reference.",
	conversation_mismatch:
		"The reference in the callback differs from the one stored on the record.",
	request_mismatch:
		"The request identifier in the callback differs from the one stored on the payment intent.",
	account_mismatch:
		"The receiving account in the callback differs from the configured account.",
	transaction_status_not_allowed:
		"A status query result is not expected for this record.",
	conflicting_confirmations:
		"Another confirmation with the same receipt carries different details.",
	verification_unavailable:
		"The provider could not confirm this payment when Senly asked.",
	verification_exhausted:
		"The provider did not confirm this payment before verification attempts ran out.",
	provider_disagrees:
		"The provider's records disagree with the details in this callback.",
	payer_phone_missing: "The callback carries no payer identifier.",
	queue_unavailable: "The job queue was unavailable.",
	internal_error: "Senly hit an internal error while handling the callback.",
	timeout: "The provider reported a timeout instead of a result.",
	amount_mismatch:
		"The amount in the callback differs from the payment intent amount.",
	phone_mismatch:
		"The payer identifier in the callback differs from the one on the payment intent.",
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
		return `The provider sent result type ${interim[1]}, which is not the final result.`;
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
