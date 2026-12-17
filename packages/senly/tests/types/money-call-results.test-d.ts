import { expectTypeOf } from "vitest";

import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";

declare const senly: Payment<SenlyOptions>;

const createdIntent = await senly.paymentIntents.create({
	amount: 100,
	currency: "KES",
	phone_number: "+254712345678",
	customer_id: "cus_0192",
});
expectTypeOf(createdIntent.id).toEqualTypeOf<string>();
expectTypeOf(createdIntent.amount).toEqualTypeOf<number>();

const confirmedIntent = await senly.paymentIntents.confirm({ id: "pi_0192" });
expectTypeOf(confirmedIntent.status).not.toBeUnknown();

const createdRefund = await senly.refunds.create({
	payment_intent_id: "pi_0192",
	amount: 100,
});
expectTypeOf(createdRefund.id).toEqualTypeOf<string>();
expectTypeOf(createdRefund.amount).toEqualTypeOf<number>();
