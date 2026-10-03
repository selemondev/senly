// Checked by `check-types`, not executed: these pin the flat call signatures consumers write against.
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import type { Redis } from "ioredis";
import { expectTypeOf } from "vitest";

import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";

declare const senly: Payment<SenlyOptions>;
declare const client: Redis;

expectTypeOf(senly.prices.create).toBeCallableWith({
	product_id: "prod_0192",
	unit_amount: 30_000,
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

// @ts-expect-error `:id` routes need params, which flat calls never forward; use `$api`.
void senly.paymentIntents.confirm({});
// @ts-expect-error `:id` routes need params, which flat calls never forward; use `$api`.
void senly.customers.update({ first_name: "Hopper" });
