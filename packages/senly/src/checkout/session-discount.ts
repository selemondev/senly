import { ApiError } from "@senly/errors";

import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import { resolveDiscountApplicability } from "@/core/discounts/applicability";
import { assertDiscountAttachable } from "@/core/discounts/attachable";
import { productTaxAmount } from "@/core/ledger/tax-allocation";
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

const discountFor = (discount: DiscountResponse, base: number): number => {
	if (base <= 0) return 0;
	const raw =
		discount.type === "PERCENTAGE"
			? Math.floor((base * discount.value) / 100)
			: discount.value;
	const capped = discount.maximum_discount_amount
		? Math.min(raw, discount.maximum_discount_amount)
		: raw;
	return Math.max(0, Math.min(capped, base));
};

export const priceCheckoutLines = (
	lines: readonly CheckoutSessionLineAmount[],
	discount: DiscountResponse | null,
	eligible: readonly boolean[] = lines.map(() => true),
): CheckoutTotals => {
	const base = lines.reduce(
		(sum, line, index) =>
			eligible[index] && line.amount > 0 ? sum + line.amount : sum,
		0,
	);
	const applied = discount ? discountFor(discount, base) : 0;
	const allocated = lines.map((line, index) =>
		applied > 0 && eligible[index] && line.amount > 0
			? Math.floor((applied * line.amount) / base)
			: 0,
	);
	let remainder = applied - allocated.reduce((sum, value) => sum + value, 0);
	for (let index = 0; remainder > 0 && index < lines.length; index += 1) {
		const line = lines[index];
		if (!line || !eligible[index] || line.amount <= (allocated[index] ?? 0))
			continue;
		allocated[index] = (allocated[index] ?? 0) + 1;
		remainder -= 1;
	}
	const priced = lines.map((line, index) => {
		const discountAmount = allocated[index] ?? 0;
		return {
			...line,
			discount_amount: discountAmount,
			tax_amount:
				discountAmount === 0
					? line.tax_amount
					: productTaxAmount(line.amount - discountAmount, line.tax_rate),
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
	},
): Promise<CheckoutTotals> => {
	const { discount } = input;
	if (!discount.active) {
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
	);
	if (totals.subtotal < discount.minimum_amount) {
		throw notApplicable(
			`Discount '${discount.code}' needs a subtotal of at least ${discount.minimum_amount}`,
			"DISCOUNT_MINIMUM_NOT_MET",
			{ minimum_amount: discount.minimum_amount },
		);
	}
	return totals;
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
