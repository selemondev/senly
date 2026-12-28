import { type Currency, Discount } from "@senly/shared";

import {
	objectMode,
	testClockRef,
} from "@/core/db/adapters/internal/adapter-shared";
import type { Discount_Response } from "@/core/db/adapters/internal/adapter-types";
import { addPrefix, toUnix } from "@/core/db/utils";
import { payerDisplayOf } from "@/core/payments/payer-identifier";
import type {
	DiscountResponse,
	PaymentMethodResponse,
	PriceResponse,
	PriceTierResponse,
} from "@/core/schemas";
import { dunningOverrideSchema } from "@/core/schemas/versions/2026-11-26/api/dunning-override.schema";
import {
	PUBLISHED_CURRENCIES,
	parsePublishedCurrency,
	type PublishedCurrency,
} from "@/core/schemas/versions/2026-12-27/api/published-currency";
import { type DunningOverride } from "@/core/subscriptions/retry-policy";
import type {
	DbCustomer,
	DbDiscountCurrencyOption,
	DbDiscountRedemption,
	DbPaymentMethod,
	DbPrice,
	DbPriceCurrencyOption,
	DbPriceTier,
	DbPriceTierCurrencyOption,
	DbProduct,
} from "@/core/types/db/schema/db";
import {
	basisPointsToPercent,
	productTaxPercent,
} from "@/core/utils/basis-points";
import { exactInteger } from "@/core/utils/exact-integer";
import { type Metadata } from "@/core/utils/metadata";

export const formatPriceCurrencyOptions = (
	rows: readonly DbPriceCurrencyOption[],
): PriceResponse["currency_options"] => {
	const options: PriceResponse["currency_options"] = {};
	for (const row of rows) {
		const currency = parsePublishedCurrency(row.currency);
		const entry: NonNullable<
			PriceResponse["currency_options"][PublishedCurrency]
		> = {
			unit_amount:
				row.unit_amount === null ? null : exactInteger(row.unit_amount),
		};
		if (row.billing_threshold_amount_gte !== null) {
			entry.billing_thresholds = {
				amount_gte: exactInteger(row.billing_threshold_amount_gte),
			};
		}
		options[currency] = entry;
	}
	return options;
};

export const formatPriceTierCurrencyOptions = (
	rows: readonly DbPriceTierCurrencyOption[],
): PriceTierResponse["currency_options"] => {
	const options: PriceTierResponse["currency_options"] = {};
	for (const row of rows) {
		options[parsePublishedCurrency(row.currency)] = {
			unit_amount: exactInteger(row.unit_amount),
			flat_amount: exactInteger(row.flat_amount),
		};
	}
	return options;
};

export const formatDiscountCurrencyOptions = (
	rows: readonly DbDiscountCurrencyOption[],
): DiscountResponse["currency_options"] => {
	const options: DiscountResponse["currency_options"] = {};
	for (const row of rows) {
		options[parsePublishedCurrency(row.currency)] = {
			amount_off: row.amount_off === null ? null : exactInteger(row.amount_off),
			minimum_amount: exactInteger(row.minimum_amount ?? 0),
			maximum_discount_amount: exactInteger(row.maximum_discount_amount ?? 0),
		};
	}
	return options;
};

export const customerResponse = (
	result: DbCustomer,
	defaultPaymentMethodId: string | null,
	balances: Partial<Record<Currency, number>> = {},
	runningMode?: () => "live" | "test" | "none",
) => ({
	id: addPrefix("customers", result.id),
	object: "customer" as const,
	email: result.email,
	first_name: result.first_name,
	last_name: result.last_name ?? null,
	phone_number: result.phone_number ?? null,
	external_id: result.external_id ?? null,
	time_zone: result.time_zone ?? null,
	account_reference: result.account_reference ?? null,
	default_payment_method: defaultPaymentMethodId
		? addPrefix("payment_methods", defaultPaymentMethodId)
		: null,
	balances: Object.fromEntries(
		PUBLISHED_CURRENCIES.flatMap((code) =>
			balances[code] === undefined ? [] : [[code, balances[code]]],
		),
	),
	// SAFETY: customers.metadata is validated by metadataSchema before write.
	metadata: result.metadata as Metadata,
	deleted: result.deleted,
	deleted_at: toUnix(result.deleted_at),
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
	mode: objectMode(result.test_clock_id, runningMode),
	test_clock_id: testClockRef(result.test_clock_id),
});

export const mapCustomerResponse = (
	customer: DbCustomer | null,
	balances: Partial<Record<Currency, number>> = {},
	runningMode?: () => "live" | "test" | "none",
) =>
	customer
		? customerResponse(
				customer,
				customer.payment_method_id ?? null,
				balances,
				runningMode,
			)
		: null;

export const storedDunning = (value: unknown): DunningOverride | null => {
	const parsed = dunningOverrideSchema.safeParse(value);
	return parsed.success ? parsed.data : null;
};

export const productResponse = (
	result: DbProduct,
	defaultPrice: PriceResponse | null,
) => ({
	id: addPrefix("products", result.id),
	object: "product" as const,
	name: result.name,
	description: result.description,
	type: result.type,
	images: result.images,
	active: result.active,
	// SAFETY: products.metadata is validated by metadataSchema before write.
	metadata: result.metadata as Metadata,
	dunning: storedDunning(result.dunning),
	marketing_features: result.marketing_features,
	package_dimensions: result.package_dimensions,
	shippable: result.shippable,
	url: result.url,
	tax: productTaxPercent(result),
	default_price: defaultPrice,
	deleted: result.deleted,
	deleted_at: result.deleted_at
		? Math.floor(result.deleted_at.getTime() / 1000)
		: null,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

export const priceResponse = (
	result: DbPrice,
	currencyOptions: PriceResponse["currency_options"] = {},
) => ({
	id: addPrefix("prices", result.id),
	object: "price" as const,
	product_id: addPrefix("products", result.product_id),
	meter_id: result.meter_id ? addPrefix("meters", result.meter_id) : null,
	unit_amount: result.unit_amount,
	currency: parsePublishedCurrency(result.currency),
	currency_options: currencyOptions,
	model: result.model,
	type: result.type,
	pricing_model: result.model,
	billing_interval: result.billing_interval,
	billing_interval_count: result.billing_interval_count,
	trial_period_days: result.trial_period_days,
	usage_aggregation: result.usage_aggregation,
	active: result.active,
	archived_at: toUnix(result.archived_at),
	// SAFETY: prices.metadata is validated by metadataSchema before write.
	metadata: result.metadata as Metadata,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	transform_quantity: {
		divide_by: result.transform_quantity_divide_by,
		round: result.transform_quantity_round,
	},
	billing_thresholds: result.billing_threshold_amount_gte
		? { amount_gte: result.billing_threshold_amount_gte }
		: null,
	tax_behavior: result.tax_behavior,
	updated_at: toUnix(result.updated_at),
});

export const priceTierResponse = (
	result: DbPriceTier,
	currencyOptions: PriceTierResponse["currency_options"] = {},
) => ({
	id: result.id,
	object: "price_tier" as const,
	price_id: addPrefix("prices", result.price_id),
	up_to: result.up_to ?? null,
	unit_amount: result.unit_amount,
	flat_amount: result.flat_amount,
	currency_options: currencyOptions,
	created_at: Math.floor(result.created_at.getTime() / 1000),
});

export const paymentMethodResponse = (result: DbPaymentMethod) => ({
	id: addPrefix("payment_methods", result.id),
	object: "payment_method" as const,
	customer_id: result.customer_id
		? addPrefix("customers", result.customer_id)
		: null,
	payer: payerDisplayOf(result),
	provider: result.payment_provider,
	is_default: result.is_default,
	// SAFETY: payment_methods.metadata is validated by metadataSchema before write.
	metadata: result.metadata as PaymentMethodResponse["metadata"],
	deleted: result.deleted,
	last_used_at: toUnix(result.last_used_at),
	deleted_at: toUnix(result.deleted_at),
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

export const discountResponse = (
	result: Discount_Response,
	currencyOptions: DiscountResponse["currency_options"] = {},
): DiscountResponse => {
	const isPercentage = result.type === "PERCENTAGE";
	const percentOff = isPercentage
		? result.percent_basis_points != null
			? basisPointsToPercent(result.percent_basis_points)
			: (result.percent_off ?? null)
		: null;
	const amountOff = !isPercentage
		? result.amount_off != null
			? exactInteger(result.amount_off)
			: null
		: null;
	return {
		id: addPrefix("discounts", result.id),
		object: "discount" as const,
		code: result.code,
		name: result.name ?? null,
		description: result.description ?? null,
		type: isPercentage ? Discount.PERCENTAGE : Discount.FIXED_AMOUNT,
		percent_off: percentOff,
		amount_off: amountOff,
		currency: result.currency ? parsePublishedCurrency(result.currency) : null,
		minimum_amount: exactInteger(result.minimum_amount ?? 0),
		maximum_discount_amount: exactInteger(result.maximum_discount_amount ?? 0),
		currency_options: currencyOptions,
		max_uses: result.max_uses ?? null,
		max_uses_per_customer: result.max_uses_per_customer,
		times_redeemed: result.times_redeemed,
		duration: result.duration,
		duration_in_months: result.duration_in_months ?? null,
		starts_at: result.starts_at
			? Math.floor(result.starts_at.getTime() / 1000)
			: null,
		expires_at: result.expires_at
			? Math.floor(result.expires_at.getTime() / 1000)
			: null,
		applies_to_all_products: result.applies_to_all_products,
		applies_to_all_prices: result.applies_to_all_prices,
		applies_to_all_customers: result.applies_to_all_customers,
		first_time_customer_only: result.first_time_customer_only,
		active: result.active,
		valid: result.valid,
		// SAFETY: metadata is stored as a validated string-valued Metadata record.
		metadata: result.metadata as DiscountResponse["metadata"],
		created_at: Math.floor(result.created_at.getTime() / 1000),
		updated_at: toUnix(result.updated_at),
	};
};

export const discountRedemptionResponse = (result: DbDiscountRedemption) => ({
	id: addPrefix("discount_redemptions", result.id),
	object: "discount_redemption" as const,
	discount_id: addPrefix("discounts", result.discount_id),
	customer_id: addPrefix("customers", result.customer_id),
	invoice_id: result.invoice_id
		? addPrefix("invoices", result.invoice_id)
		: null,
	subscription_id: result.subscription_id
		? addPrefix("subscriptions", result.subscription_id)
		: null,
	discount_code_id: result.discount_code_id
		? addPrefix("discount_codes", result.discount_code_id)
		: null,
	discount_amount: result.discount_amount,
	created_at: Math.floor(result.created_at.getTime() / 1000),
});
