import {
	creditBalance,
	type CustomerBalanceWriter,
	reclaimReturnedPayoutBalance,
} from "@/core/customer-balance";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import type { EventResponse } from "@/core/schemas";
import type { InternalAdapter, PayoutRecord } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";

type PayoutBalanceRow = Pick<
	PayoutRecord,
	"id" | "amount" | "currency" | "customer_id" | "provider" | "from_balance"
>;

const findMovement = (
	adapter: DBAdapter,
	payoutId: string,
	type: "PAYOUT" | "PAYOUT_RETURNED",
) =>
	getAdapterOperations(adapter).findOne("customer_balance_transactions", [
		{ field: "payout_id", value: stripPrefix(payoutId) },
		{ field: "type", value: type },
	]);

export const heldPayoutBalance = async (
	adapter: DBAdapter,
	payout: Pick<PayoutBalanceRow, "id" | "from_balance">,
): Promise<number> => {
	if (!payout.from_balance) return 0;
	const debited = await findMovement(adapter, payout.id, "PAYOUT");
	if (!debited) return 0;
	const returned = await findMovement(adapter, payout.id, "PAYOUT_RETURNED");
	return returned ? 0 : Math.abs(debited.amount);
};

export const returnPayoutBalance = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	payout: PayoutBalanceRow | null,
	writer: CustomerBalanceWriter,
): Promise<EventResponse | null> => {
	if (!payout || (await heldPayoutBalance(adapter, payout)) === 0) return null;
	const returned = await creditBalance(
		internalAdapter,
		adapter,
		{
			customerId: payout.customer_id,
			type: "PAYOUT_RETURNED",
			amount: payout.amount,
			currency: payout.currency,
			payoutId: payout.id,
		},
		writer,
	);
	return returned.event;
};

export const reclaimPayoutBalance = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	payout: PayoutBalanceRow,
	writer: CustomerBalanceWriter,
): Promise<{ reclaimed: number; event: EventResponse | null }> => {
	if (!payout.from_balance) return { reclaimed: 0, event: null };
	const returned = await findMovement(adapter, payout.id, "PAYOUT_RETURNED");
	if (!returned) return { reclaimed: 0, event: null };
	return reclaimReturnedPayoutBalance(
		internalAdapter,
		adapter,
		{
			customerId: payout.customer_id,
			payoutId: payout.id,
			provider: payout.provider,
			amount: returned.amount,
			currency: payout.currency,
		},
		writer,
	);
};
