import { ApiError } from "@senly/errors";
import type { Currency } from "@senly/shared";
import {
	AgentIdentityStatus,
	CheckoutSessionMode,
	Model,
	Price,
} from "@senly/shared";

import type { InvoicePricingLine } from "@/core/db/adapters/internal/adapter-types";
import { priceInvoiceLines } from "@/core/db/adapters/internal/invoice-pricing";
import { unitLineAmount } from "@/core/db/adapters/internal/usage-math";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { lineTaxCalculator } from "@/core/ledger";
import {
	priceAvailability,
	productNotActiveError,
} from "@/core/prices/availability";
import {
	findPriceAmountsIn,
	type ResolvedPriceAmount,
} from "@/core/prices/currency-options";
import { productTaxPercent } from "@/core/utils/basis-points";

import { type AgentLineItemSnapshot, PUBLISHED_CURRENCY } from "../schemas";
import type { PaymentContext } from "../types/context";

export const buildAgentQuoteSnapshot = async (
	context: PaymentContext,
	lineItems: Array<{ price_id: string; quantity: number }>,
	currency?: Currency,
): Promise<{
	mode: CheckoutSessionMode;
	currency: Currency;
	totalAmount: number;
	lineItems: AgentLineItemSnapshot[];
}> => {
	const snapshots: AgentLineItemSnapshot[] = [];
	const pricingLines: InvoicePricingLine[] = [];
	const cadences = new Set<string>();
	const recurringPriceIds = new Set<string>();
	const { findMany } = getAdapterOperations(context.adapter);
	const priceIds = [
		...new Set(lineItems.map((lineItem) => stripPrefix(lineItem.price_id))),
	];
	const priceRows =
		priceIds.length > 0
			? await findMany(
					"prices",
					[{ field: "id", value: priceIds, operator: "in" }],
					{ limit: priceIds.length },
				)
			: [];
	const pricesById = new Map(priceRows.map((row) => [row.id, row]));
	const productIds = [...new Set(priceRows.map((row) => row.product_id))];
	const productRows =
		productIds.length > 0
			? await findMany(
					"products",
					[
						{ field: "id", value: productIds, operator: "in" },
						{ field: "deleted", value: false },
					],
					{ limit: productIds.length },
				)
			: [];
	const productsById = new Map(productRows.map((row) => [row.id, row]));
	const firstLine = lineItems[0];
	const quoteCurrency =
		currency ??
		(firstLine
			? pricesById.get(stripPrefix(firstLine.price_id))?.currency
			: undefined);
	const resolvedAmounts = quoteCurrency
		? await findPriceAmountsIn(context.adapter, priceRows, quoteCurrency)
		: new Map<string, ResolvedPriceAmount | null>();

	for (const lineItem of lineItems) {
		const price = pricesById.get(stripPrefix(lineItem.price_id));
		if (!price) {
			throw new ApiError(
				`Price ${lineItem.price_id} not found`,
				"PRICE_NOT_FOUND",
				404,
			);
		}
		if (priceAvailability(price) !== "available") {
			throw new ApiError(
				`Price '${lineItem.price_id}' is not active`,
				"PRICE_NOT_ACTIVE",
				400,
			);
		}

		const productId = addPrefix("products", price.product_id);
		const product = productsById.get(price.product_id);
		if (!product) {
			throw new ApiError(
				`Product ${productId} not found`,
				"PRODUCT_NOT_FOUND",
				404,
			);
		}
		if (product.active !== true) {
			throw productNotActiveError(productId);
		}

		if (
			price.unit_amount === null ||
			price.model === Model.TIERED ||
			price.model === Model.VOLUME
		) {
			throw new ApiError(
				`Price ${lineItem.price_id} cannot be quoted without a fixed unit amount`,
				"PRICE_NOT_QUOTABLE",
				400,
			);
		}

		const resolvedCurrency = quoteCurrency ?? price.currency;
		const resolvedAmount = resolvedAmounts.get(price.id) ?? null;
		if (!resolvedAmount) {
			throw new ApiError(
				`Price ${lineItem.price_id} has no amount configured for currency ${resolvedCurrency}`,
				"CURRENCY_MISMATCH",
				400,
				{ currency: resolvedCurrency },
			);
		}
		if (resolvedAmount.kind !== "unit") {
			throw new ApiError(
				`Price ${lineItem.price_id} cannot be quoted without a fixed unit amount`,
				"PRICE_NOT_QUOTABLE",
				400,
			);
		}

		if (!product.type) {
			throw new ApiError(
				`Product ${productId} is missing a type`,
				"PRODUCT_TYPE_REQUIRED",
				400,
			);
		}

		if (price.type !== Price.ONE_TIME) {
			if (price.trial_period_days) {
				throw new ApiError(
					`Price ${lineItem.price_id} has a trial period, which an agent quote cannot start`,
					"AGENT_COMMERCE_TRIAL_NOT_SUPPORTED",
					400,
				);
			}
			if (recurringPriceIds.has(price.id)) {
				throw new ApiError(
					`Price ${lineItem.price_id} appears more than once; set its quantity instead`,
					"SUBSCRIPTION_ITEM_DUPLICATE_PRICE",
					409,
					{ param: "line_items", price_id: lineItem.price_id },
				);
			}
			recurringPriceIds.add(price.id);
			cadences.add(
				`${price.billing_interval}:${price.billing_interval_count ?? 1}`,
			);
		}

		const { amount } = unitLineAmount(
			price,
			lineItem.quantity,
			resolvedAmount.unit_amount,
		);
		if (amount === 0) {
			throw new ApiError(
				`Price ${lineItem.price_id} has no billable units at this quantity`,
				"PRICE_NOT_QUOTABLE",
				400,
			);
		}
		pricingLines.push({
			amount,
			taxRate: productTaxPercent(product),
			taxBehavior: price.tax_behavior,
			discountable: false,
			taxSubject: {
				productId: addPrefix("products", stripPrefix(product.id)),
				priceId: addPrefix("prices", stripPrefix(price.id)),
				currency: resolvedCurrency,
			},
		});
		snapshots.push({
			price_id: stripPrefix(price.id),
			product_id: stripPrefix(product.id),
			quantity: lineItem.quantity,
			currency: resolvedCurrency,
			unit_amount: resolvedAmount.unit_amount,
			amount,
			tax_amount: 0,
			product_name: product.name,
			product_type: product.type,
			price_type: price.type,
		});
	}

	const currencies = new Set(snapshots.map((lineItem) => lineItem.currency));
	if (currencies.size > 1) {
		throw new ApiError(
			"Agent commerce line items must share the same currency",
			"CURRENCY_MISMATCH",
			400,
		);
	}

	const calculator = lineTaxCalculator(context.options);
	const pricing = priceInvoiceLines(
		pricingLines,
		0,
		calculator && { calculator, customerId: undefined },
	);
	snapshots.forEach((lineItem, index) => {
		lineItem.amount = pricing.lines[index]?.amount ?? lineItem.amount;
		lineItem.tax_amount = pricing.lines[index]?.tax_amount ?? 0;
	});

	const priceTypes = new Set(snapshots.map((lineItem) => lineItem.price_type));
	if (priceTypes.has(Price.ONE_TIME) && priceTypes.size > 1) {
		throw new ApiError(
			"Agent commerce does not support mixed one-time and recurring quote items",
			"PRICE_TYPE_MISMATCH",
			400,
		);
	}

	if (cadences.size > 1) {
		throw new ApiError(
			"Every recurring price in an agent quote needs the same billing interval",
			"PRICE_BILLING_INTERVAL_MISMATCH",
			400,
			{ param: "line_items" },
		);
	}

	const mode =
		snapshots[0]?.price_type === Price.ONE_TIME
			? CheckoutSessionMode.PAYMENT
			: CheckoutSessionMode.SUBSCRIPTION;

	return {
		mode,
		currency: snapshots[0]?.currency ?? PUBLISHED_CURRENCY,
		totalAmount: pricing.total,
		lineItems: snapshots,
	};
};

export const assertActiveAgentIdentity = async (
	context: PaymentContext,
	agentIdentityId: string,
) => {
	const identity =
		await context.internalAdapter.findAgentIdentityById(agentIdentityId);

	if (!identity) {
		throw new ApiError(
			`Agent identity ${agentIdentityId} not found`,
			"AGENT_IDENTITY_NOT_FOUND",
			404,
		);
	}

	if (identity.status !== AgentIdentityStatus.ACTIVE) {
		throw new ApiError(
			`Agent identity ${agentIdentityId} is not active`,
			"AGENT_IDENTITY_NOT_ACTIVE",
			409,
		);
	}

	return identity;
};

export const evaluateAgentAuthorizationPolicy = (
	input: {
		totalAmount: number;
		currency: Currency;
		provider: string;
	},
	policy?: {
		active: boolean;
		allowed_providers: string[];
		limits?: ReadonlyArray<{ currency: Currency; max_amount: number }>;
	} | null,
) => {
	if (!policy) {
		throw new ApiError(
			"Agent commerce requires an authorization policy",
			"AGENT_AUTHORIZATION_POLICY_REQUIRED",
			400,
		);
	}
	if (!policy.active) {
		throw new ApiError(
			"Agent authorization policy is inactive",
			"AGENT_AUTHORIZATION_POLICY_INACTIVE",
			409,
		);
	}
	if (!policy.allowed_providers.includes(input.provider)) {
		throw new ApiError(
			`Provider ${input.provider} is not allowed by the agent authorization policy`,
			"AGENT_POLICY_PROVIDER_NOT_ALLOWED",
			400,
		);
	}
	const limit = policy.limits?.find(
		(entry) => entry.currency === input.currency,
	);
	if (!limit) {
		throw new ApiError(
			`Agent authorization policy does not authorize currency ${input.currency}`,
			"AGENT_CURRENCY_NOT_AUTHORIZED",
			403,
			{ currency: input.currency },
		);
	}
	if (input.totalAmount > limit.max_amount) {
		throw new ApiError(
			"Agent authorization policy max amount exceeded",
			"AGENT_POLICY_MAX_AMOUNT_EXCEEDED",
			403,
		);
	}

	return { approvalRequired: true as const };
};
