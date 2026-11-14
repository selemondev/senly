import {
	payoutFeePosting,
	payoutSettledPosting,
	postLedgerGroup,
} from "@/core/ledger";
import type { DBAdapter } from "@/core/types/db/adapter";

export const postSettledPayout = async (
	adapter: DBAdapter,
	payout: { id: string; amount: number; fee: number | null },
): Promise<void> => {
	await postLedgerGroup(
		adapter,
		payoutSettledPosting({ amount: payout.amount, sourceId: payout.id }),
	);
	if (payout.fee !== null && payout.fee > 0) {
		await postLedgerGroup(
			adapter,
			payoutFeePosting({ amount: payout.fee, sourceId: payout.id }),
		);
	}
};
