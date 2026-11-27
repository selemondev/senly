import * as z from "zod";

import {
	DOMAIN_LIST_LIMIT_DEFAULT,
	paymentIntentIdSchema,
	providerCallbackKindSchema,
	providerCallbackOutcomeSchema,
} from "../../../../src/lanes/domain/contract";
import type {
	ProviderCallbackListQueryInput,
	ProviderCallbackOutcome,
} from "../../../../src/lanes/domain/contract";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";
import type { StatusTone } from "../../lib/domain-format";
import { sentenceCase } from "../../lib/domain-labels";

export const callbacksSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
	provider: z.string().trim().min(1).max(60).optional().catch(undefined),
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
	if (search.provider !== undefined) query.provider = search.provider;
	if (search.outcome !== undefined) query.outcome = search.outcome;
	if (search.kind !== undefined) query.kind = search.kind;
	if (search.paymentIntent !== undefined) {
		query.paymentIntent = search.paymentIntent;
	}
	if (term !== "") query.search = term;
	return query;
};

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

export type ProviderCallbackResult = {
	label: "Success" | "Failed";
	tone: StatusTone;
};

export const providerResultOf = (
	providerCode: string | null,
): ProviderCallbackResult | null => {
	if (providerCode === null) return null;
	return providerCode === "0"
		? { label: "Success", tone: "positive" }
		: { label: "Failed", tone: "negative" };
};

export const callbackResponseOf = (callback: {
	providerCode: string | null;
	httpStatus: number | null;
}): { status: number; verdict: "Accepted" | "Rejected" | null } | null => {
	if (callback.httpStatus === null) return null;
	const verdict =
		callback.providerCode === null
			? null
			: callback.providerCode === "0"
				? "Accepted"
				: "Rejected";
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
