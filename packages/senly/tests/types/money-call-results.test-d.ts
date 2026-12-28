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

declare const old: Payment<SenlyOptions & { version: "2026-11-26" }>;
declare const current: Payment<SenlyOptions & { version: "2026-12-27" }>;

expectTypeOf<
	Parameters<typeof old.prices.create>[0]["currency"]
>().toEqualTypeOf<"KES" | "USD">();
expectTypeOf<
	keyof NonNullable<Parameters<typeof old.prices.create>[0]["currency_options"]>
>().toEqualTypeOf<"KES" | "USD">();
expectTypeOf(current.prices.create).toBeCallableWith({
	product_id: "prod_test",
	unit_amount: 3500,
	currency: "NGN",
	currency_options: { JPY: { unit_amount: 900 } },
});
type OldAttempt = NonNullable<
	Awaited<ReturnType<typeof old.paymentIntents.create>>["latest_attempt"]
>;
type CurrentAttempt = NonNullable<
	Awaited<ReturnType<typeof current.paymentIntents.create>>["latest_attempt"]
>;
expectTypeOf<OldAttempt["flow"]>().toEqualTypeOf<
	"PUSH_PROMPT" | "PAYER_TRANSFER" | "UNSOLICITED"
>();
expectTypeOf<CurrentAttempt["flow"]>().toEqualTypeOf<
	OldAttempt["flow"] | "HOSTED" | "POPUP"
>();
