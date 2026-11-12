import { ApiError } from "@senly/errors";

import { now, realClock } from "@/core/context/clock";
import {
	calculateDiscountAmount,
	priceInvoiceLines,
} from "@/core/db/adapters/internal-adapter";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { resolveDiscountApplicability } from "@/core/discounts/applicability";
import { assertDiscountAttachable } from "@/core/discounts/attachable";
import {
	discountAvailability,
	discountResponseAvailability,
} from "@/core/discounts/availability";
import {
	calculateLineTax,
	type LineTaxCalculator,
} from "@/core/ledger/tax-allocation";
import type { DiscountResponse } from "@/core/schemas";
import type {
	CheckoutSessionLineAmount,
	InternalAdapter,
} from "@/core/types/context";
import type { DBAdapter, DBTransactionAdapter } from "@/core/types/db/adapter";

export type DiscountedCheckoutLine = CheckoutSessionLineAmount & {
	discount_amount: number;
};

export type CheckoutTotals = {
	lines: DiscountedCheckoutLine[];
	subtotal: number;
	discount: number;
	net: number;
	tax: number;
	total: number;
};

export const priceCheckoutLines = (
	lines: readonly CheckoutSessionLineAmount[],
	discount: DiscountResponse | null,
	eligible: readonly boolean[] = lines.map(() => true),
	options: {
		invoicePricing?: boolean;
		lineTax?: LineTaxCalculator;
		customerId: string;
	},
): CheckoutTotals => {
	const base = lines.reduce(
		(sum, line, index) =>
			eligible[index] && line.price_amount > 0 ? sum + line.price_amount : sum,
		0,
	);
	const applied = discount ? calculateDiscountAmount(discount, base) : 0;
	if (options.invoicePricing) {
		const invoiceLineTax = options.lineTax
			? {
					calculator: options.lineTax,
					customerId: addPrefix("customers", stripPrefix(options.customerId)),
				}
			: undefined;
		const pricing = priceInvoiceLines(
			lines.map((line, index) => ({
				amount: line.price_amount,
				taxRate: line.tax_rate,
				discountable: eligible[index] ?? false,
				...(invoiceLineTax && {
					taxSubject: {
						productId: addPrefix("products", stripPrefix(line.product_id)),
						priceId: line.price_id,
						currency: line.currency,
					},
				}),
			})),
			applied,
			invoiceLineTax,
		);
		return {
			lines: lines.map((line, index) => ({
				...line,
				amount: pricing.lines[index]?.amount ?? line.amount,
				discount_amount: pricing.lines[index]?.discount_amount ?? 0,
				tax_amount: pricing.lines[index]?.tax_amount ?? 0,
			})),
			subtotal: pricing.subtotal,
			discount: pricing.discount,
			net: pricing.subtotal - pricing.discount,
			tax: pricing.tax,
			total: pricing.total,
		};
	}
	const allocated = lines.map((line, index) =>
		applied > 0 && eligible[index] && line.price_amount > 0
			? Math.floor((applied * line.price_amount) / base)
			: 0,
	);
	let remainder = applied - allocated.reduce((sum, value) => sum + value, 0);
	for (let index = 0; remainder > 0 && index < lines.length; index += 1) {
		const line = lines[index];
		if (
			!line ||
			!eligible[index] ||
			line.price_amount <= (allocated[index] ?? 0)
		)
			continue;
		allocated[index] = (allocated[index] ?? 0) + 1;
		remainder -= 1;
	}
	const priced = lines.map((line, index) => {
		const discountAmount = allocated[index] ?? 0;
		if (discountAmount === 0) return { ...line, discount_amount: 0 };
		const taxed = calculateLineTax(
			{
				amount: line.price_amount - discountAmount,
				taxRate: line.tax_rate,
				productId: addPrefix("products", stripPrefix(line.product_id)),
				priceId: line.price_id,
				customerId: options.customerId,
				currency: line.currency,
			},
			options.lineTax,
		);
		return {
			...line,
			amount: taxed.amount + discountAmount,
			discount_amount: discountAmount,
			tax_amount: taxed.taxAmount,
		};
	});
	const subtotal = priced.reduce((sum, line) => sum + line.amount, 0);
	const tax = priced.reduce((sum, line) => sum + line.tax_amount, 0);
	return {
		lines: priced,
		subtotal,
		discount: applied,
		net: subtotal - applied,
		tax,
		total: subtotal - applied + tax,
	};
};

const notApplicable = (
	message: string,
	reason: string,
	extra: Record<string, unknown> = {},
): ApiError =>
	new ApiError(message, "DISCOUNT_NOT_APPLICABLE", 422, {
		reason,
		...extra,
	});

export const resolveCheckoutDiscount = async (
	adapter: DBAdapter | DBTransactionAdapter,
	internalAdapter: InternalAdapter,
	input: {
		discount: DiscountResponse;
		customer_id: string;
		lines: readonly CheckoutSessionLineAmount[];
		invoicePricing?: boolean;
		lineTax?: LineTaxCalculator;
	},
): Promise<CheckoutTotals> => {
	const { discount } = input;
	if (discountResponseAvailability(discount, now()) === "inactive") {
		throw notApplicable(
			`Discount '${discount.code}' is not active`,
			"DISCOUNT_INACTIVE",
		);
	}
	try {
		await assertDiscountAttachable(
			internalAdapter,
			discount,
			input.customer_id,
		);
	} catch (error) {
		if (error instanceof ApiError) {
			throw notApplicable(error.message, error.errorCode);
		}
		throw error;
	}
	const applicability = await resolveDiscountApplicability(adapter, {
		discount_id: discount.id,
		customer_id: input.customer_id,
		items: input.lines.map((line) => ({
			price_id: line.price_id,
			product_id: line.product_id,
		})),
	});
	if (!applicability.applicable) {
		throw notApplicable(applicability.message, applicability.code);
	}
	const totals = priceCheckoutLines(
		input.lines,
		discount,
		applicability.eligible,
		{
			invoicePricing: input.invoicePricing,
			lineTax: input.lineTax,
			customerId: input.customer_id,
		},
	);
	const eligibleBase = input.lines.reduce(
		(sum, line, index) =>
			applicability.eligible[index] && line.price_amount > 0
				? sum + line.price_amount
				: sum,
		0,
	);
	if (eligibleBase < discount.minimum_amount) {
		throw notApplicable(
			`Discount '${discount.code}' needs a subtotal of at least ${discount.minimum_amount}`,
			"DISCOUNT_MINIMUM_NOT_MET",
			{ minimum_amount: discount.minimum_amount },
		);
	}
	return totals;
};

export const claimCheckoutDiscount = async (
	adapter: DBAdapter | DBTransactionAdapter,
	input: { discount_id: string; customer_id: string },
): Promise<boolean> => {
	const { findOne, update, count } = getAdapterOperations(adapter);
	const discountId = stripPrefix(input.discount_id);
	const customerId = stripPrefix(input.customer_id);
	const locked = await update(
		"discounts",
		[{ field: "id", value: discountId }],
		{
			updated_at: realClock.now(),
		},
	);
	const discount =
		locked ??
		(await findOne("discounts", [{ field: "id", value: discountId }]));
	if (!discount) return false;
	const at = now();
	if (discountAvailability(discount, at) !== "available") return false;
	if (
		discount.max_uses !== null &&
		discountAvailability(
			discount,
			at,
			await count("discount_redemptions", [
				{ field: "discount_id", value: discountId },
			]),
		) === "used_up"
	) {
		return false;
	}
	return !(
		discount.max_uses_per_customer !== null &&
		(await count("discount_redemptions", [
			{ field: "discount_id", value: discountId },
			{ field: "customer_id", value: customerId },
		])) >= discount.max_uses_per_customer
	);
};

export const recordCheckoutDiscountRedemption = async (
	adapter: DBAdapter | DBTransactionAdapter,
	input: {
		discount_id: string;
		customer_id: string;
		subscription_id: string | null;
		discount_amount: number;
	},
): Promise<void> => {
	const { create } = getAdapterOperations(adapter);
	await create("discount_redemptions", {
		discount_id: stripPrefix(input.discount_id),
		customer_id: stripPrefix(input.customer_id),
		invoice_id: null,
		subscription_id: input.subscription_id
			? stripPrefix(input.subscription_id)
			: null,
		discount_amount: input.discount_amount,
	});
};
