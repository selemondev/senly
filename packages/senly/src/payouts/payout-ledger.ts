import type { CurrencyCode } from "@senly/shared";

import {
	payoutFeePosting,
	payoutSettledPosting,
	postLedgerGroup,
} from "@/core/ledger";
import { ledgerNetwork } from "@/core/payments/ledger-network";
import type { DBAdapter } from "@/core/types/db/adapter";

export const postSettledPayout = async (
	adapter: DBAdapter,
	payout: {
		id: string;
		amount: number;
		currency: CurrencyCode;
		provider: string;
		fee: number | null;
	},
	fromBalance = 0,
): Promise<void> => {
	const network = ledgerNetwork(payout.provider);
	await postLedgerGroup(
		adapter,
		payoutSettledPosting({
			amount: payout.amount,
			currency: payout.currency,
			network,
			fromBalance,
			sourceId: payout.id,
		}),
	);
	if (payout.fee !== null && payout.fee > 0) {
		await postLedgerGroup(
			adapter,
			payoutFeePosting({
				amount: payout.fee,
				currency: payout.currency,
				network,
				sourceId: payout.id,
			}),
		);
	}
};
