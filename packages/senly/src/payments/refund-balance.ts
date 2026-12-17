import {
	creditBalance,
	reclaimReturnedRefundBalance,
} from "@/core/customer-balance";
import { getAdapterOperations } from "@/core/db/hooks";
import type { EventResponse, RefundResponse } from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";

type RefundBalanceRow = Pick<
	RefundResponse,
	| "id"
	| "amount"
	| "currency"
	| "customer_id"
	| "payment_intent_id"
	| "provider"
	| "from_balance"
>;

export const returnRefundBalance = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	refund: RefundBalanceRow | null,
	writer: { apiVersion: string; requestId?: string | null },
): Promise<EventResponse | null> => {
	if (!refund?.from_balance) return null;
	const returned = await creditBalance(
		internalAdapter,
		adapter,
		{
			customerId: refund.customer_id,
			type: "REFUND_RETURNED",
			amount: refund.amount,
			currency: refund.currency,
			refundId: refund.id,
			paymentIntentId: refund.payment_intent_id,
		},
		writer,
	);
	return returned.event;
};

export const heldRefundBalance = async (
	adapter: DBAdapter,
	refund: Pick<RefundBalanceRow, "id" | "from_balance">,
): Promise<number> => {
	if (!refund.from_balance) return 0;
	const { findOne } = getAdapterOperations(adapter);
	const debited = await findOne("customer_balance_transactions", [
		{ field: "refund_id", value: refund.id },
		{ field: "type", value: "REFUND" },
	]);
	if (!debited) return 0;
	const returned = await findOne("customer_balance_transactions", [
		{ field: "refund_id", value: refund.id },
		{ field: "type", value: "REFUND_RETURNED" },
	]);
	return returned ? 0 : Math.abs(debited.amount);
};

export const reclaimRefundBalance = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	refund: RefundBalanceRow,
	writer: { apiVersion: string; requestId?: string | null },
): Promise<{
	reclaimed: number;
	shortfall: number;
	event: EventResponse | null;
} | null> => {
	if (!refund.from_balance) return null;
	const returned = await getAdapterOperations(adapter).findOne(
		"customer_balance_transactions",
		[
			{ field: "refund_id", value: refund.id },
			{ field: "type", value: "REFUND_RETURNED" },
		],
	);
	if (!returned) return null;
	const { reclaimed, event } = await reclaimReturnedRefundBalance(
		internalAdapter,
		adapter,
		{
			customerId: refund.customer_id,
			refundId: refund.id,
			paymentIntentId: refund.payment_intent_id,
			provider: refund.provider,
			amount: returned.amount,
			currency: refund.currency,
		},
		writer,
	);
	return { reclaimed, shortfall: returned.amount - reclaimed, event };
};
