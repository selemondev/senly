import { describe, expect, test } from "vitest";

import { customerCreateSchema } from "@/core/schemas/versions/2026-11-26/api/customer.schema";
import { priceCreateSchema } from "@/core/schemas/versions/2026-11-26/api/price.schema";
import { subscriptionCreateRequestSchema } from "@/core/schemas/versions/2026-11-26/api/subscription.schema";

type NestedNode = string | { next: NestedNode };
type NestedMetadata = { root: NestedNode };

const nested = (levels: number): NestedMetadata => {
	let value: NestedNode = "leaf";
	for (let level = 0; level < levels; level += 1) value = { next: value };
	return { root: value };
};

const customerWith = (metadata: NestedMetadata) =>
	customerCreateSchema.safeParse({
		email: "wanjiku@example.com",
		first_name: "Wanjiku",
		metadata,
	}).success;

describe("metadata depth", () => {
	test("20 levels are accepted and 21 are refused", () => {
		expect({
			twenty: customerWith(nested(19)),
			twentyOne: customerWith(nested(20)),
			fiveThousand: customerWith(nested(5_000)),
		}).toEqual({ twenty: true, twentyOne: false, fiveThousand: false });
	});
});

describe("trial length", () => {
	const subscription = {
		customer_id: "cus_01923f3a-7c2e-7000-8000-000000000001",
		items: [{ price_id: "price_01923f3a-7c2e-7000-8000-000000000002" }],
	};
	const price = {
		product_id: "prod_01923f3a-7c2e-7000-8000-000000000003",
		type: "RECURRING",
		unit_amount: 1000,
		billing_interval: "MONTH",
		billing_interval_count: 1,
		currency: "KES",
	};

	test("a subscription trial of 730 days is accepted and 731 is refused", () => {
		const parse = (trial_period_days: number) =>
			subscriptionCreateRequestSchema.safeParse({
				...subscription,
				trial_period_days,
			}).success;

		expect({ at: parse(730), over: parse(731) }).toEqual({
			at: true,
			over: false,
		});
	});

	test("a price trial of 730 days is accepted and 731 is refused", () => {
		const parse = (trial_period_days: number) =>
			priceCreateSchema.safeParse({ ...price, trial_period_days }).success;

		expect({ at: parse(730), over: parse(731) }).toEqual({
			at: true,
			over: false,
		});
	});
});
