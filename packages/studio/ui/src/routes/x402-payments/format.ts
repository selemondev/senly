import * as z from "zod";

import {
	DOMAIN_LIST_LIMIT_DEFAULT,
	x402PaymentStatusSchema,
} from "../../../../src/lanes/domain/contract";
import type {
	X402PaymentListQueryInput,
	X402PaymentStatus,
} from "../../../../src/lanes/domain/contract";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";
import type { StatusTone } from "../../lib/domain-format";

export const X402_PAYMENT_STATUS_LABELS: Record<X402PaymentStatus, string> = {
	VERIFIED: "Verified",
	CLAIMED: "Claimed",
	SETTLING: "Settling",
	UNCONFIRMED: "Unconfirmed",
	DELIVERED: "Delivered",
	UNDELIVERED: "Paid, not delivered",
	DELIVERY_LOST: "Delivery lost",
	VOIDED: "Voided",
};

export const X402_PAYMENT_STATUS_TONES: Record<X402PaymentStatus, StatusTone> =
	{
		VERIFIED: "info",
		CLAIMED: "info",
		SETTLING: "info",
		UNCONFIRMED: "warning",
		DELIVERED: "positive",
		UNDELIVERED: "warning",
		DELIVERY_LOST: "negative",
		VOIDED: "neutral",
	};

export const x402PaymentsSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
	status: x402PaymentStatusSchema.optional().catch(undefined),
});

export type X402PaymentsSearch = z.infer<typeof x402PaymentsSearchSchema>;

export const initialX402PaymentsSearch: X402PaymentsSearch = {
	limit: DOMAIN_LIST_LIMIT_DEFAULT,
};

export const x402PaymentQueryFromSearch = (
	search: X402PaymentsSearch,
): X402PaymentListQueryInput => {
	const query: X402PaymentListQueryInput = {
		limit: search.limit,
		startingAfter: search.starting_after,
		endingBefore: search.ending_before,
	};
	if (search.status !== undefined) query.status = search.status;
	return query;
};
