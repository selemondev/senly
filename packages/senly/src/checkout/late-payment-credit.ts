import type { Currency } from "@senly/shared";

import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix } from "@/core/db/utils";
import type { DBAdapter } from "@/core/types/db/adapter";
import { exactInteger } from "@/core/utils/exact-integer";

export type LateCheckoutCreditKind = "expired_checkout" | "superseded_checkout";

const LATE_CHECKOUT_CREDIT_KINDS: readonly LateCheckoutCreditKind[] = [
	"expired_checkout",
	"superseded_checkout",
];

export const lateCheckoutCreditKey = (
	kind: LateCheckoutCreditKind,
	paymentIntentId: string,
) => `${kind}:${addPrefix("payment_intents", paymentIntentId)}`;

export const findLateCheckoutCredits = (
	adapter: DBAdapter,
	paymentIntent: { id: string; customer_id: string; currency: Currency },
) =>
	getAdapterOperations(adapter).findMany(
		"customer_balance_transactions",
		[
			{ field: "customer_id", value: paymentIntent.customer_id },
			{
				field: "idempotency_key",
				value: LATE_CHECKOUT_CREDIT_KINDS.map((kind) =>
					lateCheckoutCreditKey(kind, paymentIntent.id),
				),
				operator: "in",
			},
			{ field: "currency", value: paymentIntent.currency },
		],
		{ limit: LATE_CHECKOUT_CREDIT_KINDS.length },
	);

export const lateCheckoutCreditTotal = async (
	adapter: DBAdapter,
	paymentIntent: { id: string; customer_id: string; currency: Currency },
): Promise<number> =>
	(await findLateCheckoutCredits(adapter, paymentIntent)).reduce(
		(sum, credit) => exactInteger(sum + exactInteger(credit.amount)),
		0,
	);
