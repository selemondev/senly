import {
	type AttemptWriteStores,
	openStkRound,
	recordStkAttemptPrompt,
} from "@/core/payments/attempts/attempt-rounds";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";

type AttemptStores = {
	adapter: DBAdapter;
	internalAdapter: InternalAdapter;
	paymentRegistry?: AttemptWriteStores["paymentRegistry"];
};

const writeStores = (stores: AttemptStores): AttemptWriteStores => ({
	...stores,
	paymentRegistry: stores.paymentRegistry,
});

const intentOf = async (stores: AttemptStores, paymentIntentId: string) => {
	const intent =
		await stores.internalAdapter.findPaymentIntentById(paymentIntentId);
	if (!intent) throw new Error(`Payment intent ${paymentIntentId} not found`);
	return intent;
};

export const seedStkRound = async (
	stores: AttemptStores,
	paymentIntentId: string,
	notBefore?: Date,
) =>
	(
		await openStkRound(
			writeStores(stores),
			await intentOf(stores, paymentIntentId),
			{
				notBefore,
				dunningAttempt: null,
			},
		)
	).id;

export const seedStkPrompt = async (
	stores: AttemptStores,
	paymentIntentId: string,
	checkoutRequestId: string,
	options: { superseded?: boolean; key?: string; phoneNumber?: string } = {},
) => {
	const intent = await intentOf(stores, paymentIntentId);
	const payer = await stores.internalAdapter.findPaymentIntentPayer(intent.id);
	await recordStkAttemptPrompt(writeStores(stores), intent, options.key, {
		checkoutRequestId,
		merchantRequestId: `mr_${checkoutRequestId}`,
		phoneNumber: options.phoneNumber ?? payer?.phone_number ?? "",
		superseded: options.superseded === true,
	});
};
