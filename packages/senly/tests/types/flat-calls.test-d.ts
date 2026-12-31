import type { PaymentProvider } from "@senly/provider";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import type { Redis } from "ioredis";
import { expectTypeOf } from "vitest";

import { createSenly } from "@/core/init";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";

declare const senly: Payment<SenlyOptions>;
declare const client: Redis;

expectTypeOf(senly.prices.create).toBeCallableWith({
	product_id: "prod_0192",
	unit_amount: 30_000,
	currency: "KES",
});

expectTypeOf(senly.products.create).toBeCallableWith({ name: "Course" });

expectTypeOf(senly.checkout.sessions.create).toBeCallableWith({
	mode: "PAYMENT",
	customer_id: "cus_0192",
	success_url: "/billing/success",
	cancel_url: "/billing/cancel",
	line_items: [{ price_id: "price_0192" }],
});

expectTypeOf(senly.checkout.sessions.create).toBeCallableWith(
	{
		mode: "PAYMENT",
		customer_id: "cus_0192",
		success_url: "/billing/success",
		cancel_url: "/billing/cancel",
		line_items: [{ price_id: "price_0192", quantity: 2 }],
	},
	{ idempotencyKey: "order-42" },
);

expectTypeOf(ioRedisAdapter).toBeCallableWith({ client });

// @ts-expect-error a coerced query field still takes the parsed type, not `unknown`.
void senly.prices.list({ limit: "abc" });
expectTypeOf(senly.prices.list).toBeCallableWith({ limit: 20 });

expectTypeOf(senly.customers.update).toBeCallableWith({
	id: "cus_0192",
	first_name: "Hopper",
});
expectTypeOf(senly.subscriptions.cancel).toBeCallableWith(
	{ id: "sub_0192", cancel_at_period_end: true },
	{ idempotencyKey: "cancel-42" },
);
expectTypeOf(senly.subscriptionItems.seats.revoke).toBeCallableWith({
	id: "si_0192",
	seatId: "seat_0192",
});
expectTypeOf(senly.meters.usage).toBeCallableWith({
	id: "meter_0192",
	customer_id: "cus_0192",
	period_start: new Date(0),
	period_end: new Date(),
});

// @ts-expect-error a `:id` route needs its path param.
void senly.paymentIntents.confirm({});
// @ts-expect-error a `:id` route needs its path param.
void senly.customers.update({ first_name: "Hopper" });
// @ts-expect-error every path param is required, not just the first.
void senly.subscriptionItems.seats.revoke({ id: "si_0192" });

declare const provider: PaymentProvider;
declare const baseOptions: SenlyOptions;
// @ts-expect-error Only provider definitions can register payment channels.
void createSenly({ ...baseOptions, providers: { shop: { apiKey: "inline" } } });

const december = { ...baseOptions, version: "2026-12-27" } as const;
const standard = createSenly(december);
const configured = createSenly({ ...december, providers: { shop: provider } });
expectTypeOf(configured.checkout.sessions).toEqualTypeOf<
	typeof standard.checkout.sessions
>();
expectTypeOf<
	Extract<
		keyof typeof configured.checkout.sessions,
		"options" | "pay" | "payment"
	>
>().toBeNever();
