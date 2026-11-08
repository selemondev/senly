import { runWithTransaction } from "@/core/context";
import type { DBAdapter } from "@/core/types/db/adapter";

import {
	type CustomerStateChangedContext,
	emitCustomerStateChanged,
} from "./state-changed";

export type CreditExpiryContext = CustomerStateChangedContext & {
	adapter: DBAdapter;
};

export const expireMeterCreditWithState = async (
	ctx: CreditExpiryContext,
	creditId: string,
): Promise<number> =>
	await runWithTransaction(ctx.adapter, async () => {
		const result = await ctx.internalAdapter.expireMeterCredit(creditId);
		if (result && result.expired > 0) {
			await emitCustomerStateChanged(ctx, result.customer_id);
		}
		return result?.expired ?? 0;
	});
