import * as z from "zod";

import {
	DOMAIN_LIST_LIMIT_DEFAULT,
	paymentIntentIdSchema,
	providerCallbackKindSchema,
	providerCallbackOutcomeSchema,
} from "../../../../src/lanes/domain/contract";
import type {
	ProviderCallbackKind,
	ProviderCallbackListQueryInput,
	ProviderCallbackOutcome,
} from "../../../../src/lanes/domain/contract";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";
import type { StatusTone } from "../../lib/domain-format";

export const callbacksSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
	outcome: providerCallbackOutcomeSchema.optional().catch(undefined),
	kind: providerCallbackKindSchema.optional().catch(undefined),
	paymentIntent: paymentIntentIdSchema.optional().catch(undefined),
	q: z.string().trim().min(1).max(100).optional().catch(undefined),
});

export type CallbacksSearch = z.infer<typeof callbacksSearchSchema>;

export const initialCallbacksSearch: CallbacksSearch = {
	limit: DOMAIN_LIST_LIMIT_DEFAULT,
};

export const callbackQueryFromSearch = (
	search: CallbacksSearch,
): ProviderCallbackListQueryInput => {
	const term = (search.q ?? "").trim();
	const query: ProviderCallbackListQueryInput = {
		limit: search.limit,
		startingAfter: search.starting_after,
		endingBefore: search.ending_before,
	};
	if (search.outcome !== undefined) query.outcome = search.outcome;
	if (search.kind !== undefined) query.kind = search.kind;
	if (search.paymentIntent !== undefined) {
		query.paymentIntent = search.paymentIntent;
	}
	if (term !== "") query.search = term;
	return query;
};

export const CALLBACK_KIND_LABELS: Record<ProviderCallbackKind, string> = {
	stk: "STK",
	transaction_status: "Transaction Status",
	transaction_status_timeout: "Transaction Status timeout",
	reversal: "Reversal",
	b2c_result: "B2C Result",
	account_balance_result: "Account Balance Result",
	c2b_validation: "C2B validation",
	c2b_confirmation: "C2B confirmation",
	pull: "Pull",
	unknown: "Unknown",
};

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

export const CALLBACK_CORRELATION_LABELS: Record<ProviderCallbackKind, string> =
	{
		stk: "CheckoutRequestID",
		transaction_status: "OriginatorConversationID",
		transaction_status_timeout: "OriginatorConversationID",
		reversal: "OriginatorConversationID",
		b2c_result: "OriginatorConversationID",
		account_balance_result: "OriginatorConversationID",
		c2b_validation: "TransID",
		c2b_confirmation: "TransID",
		pull: "Reference",
		unknown: "Reference",
	};

export type MpesaResult = { label: "Success" | "Failed"; tone: StatusTone };

export const mpesaResultOf = (
	kind: ProviderCallbackKind,
	resultCode: string | null,
): MpesaResult | null => {
	if (resultCode === null || kind === "c2b_validation") return null;
	return resultCode === "0"
		? { label: "Success", tone: "positive" }
		: { label: "Failed", tone: "negative" };
};

export const callbackResponseOf = (callback: {
	kind: ProviderCallbackKind;
	resultCode: string | null;
	httpStatus: number | null;
}): { status: number; verdict: "Accepted" | "Rejected" | null } | null => {
	if (callback.httpStatus === null) return null;
	const verdict =
		callback.kind === "c2b_validation" && callback.resultCode !== null
			? callback.resultCode === "0"
				? "Accepted"
				: "Rejected"
			: null;
	return { status: callback.httpStatus, verdict };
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
