import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import type { DBAdapter, DBTransactionAdapter } from "@/core/types/db/adapter";

export type DiscountApplicabilityItem = {
	price_id: string;
	product_id: string;
};

export type DiscountNotApplicableCode =
	| "DISCOUNT_NOT_FOUND"
	| "DISCOUNT_NOT_APPLICABLE_TO_CUSTOMER"
	| "DISCOUNT_FIRST_TIME_CUSTOMER_ONLY"
	| "DISCOUNT_NOT_APPLICABLE_TO_ITEMS";

export type DiscountApplicability =
	| { applicable: true; eligible: boolean[] }
	| {
			applicable: false;
			eligible: boolean[];
			code: DiscountNotApplicableCode;
			message: string;
	  };

export type DiscountRestrictions = {
	applies_to_all_products: boolean;
	applies_to_all_prices: boolean;
	applies_to_all_customers: boolean;
	first_time_customer_only: boolean;
	restricted_product_ids: ReadonlySet<string> | null;
	restricted_price_ids: ReadonlySet<string> | null;
	customer_allowed: boolean;
	first_time_customer: boolean;
};

export const evaluateDiscountApplicability = (
	restrictions: DiscountRestrictions,
	items: readonly DiscountApplicabilityItem[],
): DiscountApplicability => {
	const eligible = items.map((item) => {
		const productOk =
			restrictions.restricted_product_ids === null ||
			restrictions.restricted_product_ids.has(stripPrefix(item.product_id));
		const priceOk =
			restrictions.restricted_price_ids === null ||
			restrictions.restricted_price_ids.has(stripPrefix(item.price_id));
		return productOk && priceOk;
	});

	if (
		!restrictions.applies_to_all_customers &&
		!restrictions.customer_allowed
	) {
		return {
			applicable: false,
			eligible,
			code: "DISCOUNT_NOT_APPLICABLE_TO_CUSTOMER",
			message: "This discount is not available to this customer",
		};
	}

	if (
		restrictions.first_time_customer_only &&
		!restrictions.first_time_customer
	) {
		return {
			applicable: false,
			eligible,
			code: "DISCOUNT_FIRST_TIME_CUSTOMER_ONLY",
			message:
				"This discount is only available to customers with no prior purchases",
		};
	}

	if (!eligible.some(Boolean)) {
		return {
			applicable: false,
			eligible,
			code: "DISCOUNT_NOT_APPLICABLE_TO_ITEMS",
			message:
				"This discount does not apply to any of the subscription's products or prices",
		};
	}

	return { applicable: true, eligible };
};

export const resolveDiscountApplicability = async (
	adapter: DBAdapter | DBTransactionAdapter,
	input: {
		discount_id: string;
		customer_id: string;
		items: readonly DiscountApplicabilityItem[];
		include_deleted?: boolean;
	},
): Promise<DiscountApplicability> => {
	const { findOne, count, countBy } = getAdapterOperations(adapter);
	const discountId = stripPrefix(input.discount_id);
	const customerId = stripPrefix(input.customer_id);

	const discount = await findOne("discounts", [
		{ field: "id", value: discountId },
		...(input.include_deleted
			? []
			: [{ field: "deleted" as const, value: false }]),
	]);
	if (!discount) {
		return {
			applicable: false,
			eligible: input.items.map(() => false),
			code: "DISCOUNT_NOT_FOUND",
			message: `Discount '${input.discount_id}' not found`,
		};
	}

	const restrictedIds = async (
		model: "discount_products" | "discount_prices",
		field: "product_id" | "price_id",
		ids: string[],
	): Promise<ReadonlySet<string> | null> => {
		const listed = await count(model, [
			{ field: "discount_id", value: discountId },
		]);
		if (listed === 0) return null;
		if (ids.length === 0) return new Set();
		const matches = await countBy(model, field, [
			{ field: "discount_id", value: discountId },
			{ field, operator: "in", value: ids },
		]);
		return new Set(matches.map((row) => String(row.key)));
	};

	const productIds = [
		...new Set(
			input.items
				.map((item) => stripPrefix(item.product_id))
				.filter((id) => id.length > 0),
		),
	];
	const priceIds = [
		...new Set(
			input.items
				.map((item) => stripPrefix(item.price_id))
				.filter((id) => id.length > 0),
		),
	];

	const restricted_product_ids = discount.applies_to_all_products
		? null
		: await restrictedIds("discount_products", "product_id", productIds);
	const restricted_price_ids = discount.applies_to_all_prices
		? null
		: await restrictedIds("discount_prices", "price_id", priceIds);

	const customer_allowed =
		discount.applies_to_all_customers ||
		(await count("discount_customers", [
			{ field: "discount_id", value: discountId },
			{ field: "customer_id", value: customerId },
		])) > 0;

	const first_time_customer =
		!discount.first_time_customer_only ||
		((await count("payment_intents", [
			{ field: "customer_id", value: customerId },
			{ field: "status", value: "SUCCEEDED" },
		])) === 0 &&
			(await count("invoices", [
				{ field: "customer_id", value: customerId },
				{ field: "status", value: "PAID" },
				{ field: "amount_paid", operator: "gt", value: 0 },
			])) === 0);

	return evaluateDiscountApplicability(
		{
			applies_to_all_products: discount.applies_to_all_products,
			applies_to_all_prices: discount.applies_to_all_prices,
			applies_to_all_customers: discount.applies_to_all_customers,
			first_time_customer_only: discount.first_time_customer_only,
			restricted_product_ids,
			restricted_price_ids,
			customer_allowed,
			first_time_customer,
		},
		input.items,
	);
};
