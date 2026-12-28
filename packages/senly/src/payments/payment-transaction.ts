import { Transaction } from "@senly/shared";

import { stripPrefix } from "@/core/db/utils";
import type { InternalAdapter } from "@/core/types/context";

export const findPaymentTransactionId = async (
	internalAdapter: InternalAdapter,
	paymentIntentId: string,
): Promise<string | undefined> => {
	const payment = (
		await internalAdapter.findTransactionsByPaymentIntent(
			stripPrefix(paymentIntentId),
		)
	).find((transaction) => transaction.type === Transaction.PAYMENT);
	return payment ? stripPrefix(payment.id) : undefined;
};
