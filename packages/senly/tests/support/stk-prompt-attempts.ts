import { recordStkAttemptPrompt } from "@/core/payments/attempts/stk-attempts";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";

export const seedStkPrompt = async (
	stores: { adapter: DBAdapter; internalAdapter: InternalAdapter },
	paymentIntentId: string,
	checkoutRequestId: string,
	options: { superseded?: boolean; key?: string; phoneNumber?: string } = {},
) => {
	const intent =
		await stores.internalAdapter.findPaymentIntentById(paymentIntentId);
	if (!intent) throw new Error(`Payment intent ${paymentIntentId} not found`);
	await recordStkAttemptPrompt(stores, intent, options.key, {
		checkoutRequestId,
		merchantRequestId: `mr_${checkoutRequestId}`,
		phoneNumber: options.phoneNumber ?? intent.phone_number,
		superseded: options.superseded === true,
	});
};
