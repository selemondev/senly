import { ApiError } from "@senly/errors";
import { TaxBehavior } from "@senly/shared";

import { now } from "@/core/context/clock";
import {
	INVOICE_TOTAL_LIMIT_MESSAGE,
	LINE_TAX_LIMIT_MESSAGE,
} from "@/core/db/adapters/internal/adapter-constants";
import type {
	DiscountFirstApplied,
	InvoiceLineTax,
	InvoiceLineTaxSubject,
	InvoicePricing,
	InvoicePricingLine,
	InvoiceTotals,
} from "@/core/db/adapters/internal/adapter-types";
import { addPrefix } from "@/core/db/utils";
import { allocateByAmount } from "@/core/discounts/stack";
import {
	calculateLineTax,
	inclusiveLineTax,
	type LineTax,
} from "@/core/ledger/tax-allocation";
import { addZonedMonths } from "@/core/subscriptions/zoned-time";
import type {
	DbDiscount,
	DbPrice,
	DbSubscription,
} from "@/core/types/db/schema/db";
import {
	BASIS_POINTS_DENOMINATOR,
	percentToBasisPoints,
} from "@/core/utils/basis-points";
import { exactInteger } from "@/core/utils/exact-integer";

export const prorateRemainingPeriod = (
	amount: number,
	periodStart: Date | null | undefined,
	periodEnd: Date | null | undefined,
	at: Date = now(),
): number => {
	if (!periodStart || !periodEnd || amount === 0) {
		return 0;
	}

	const startMs = periodStart.getTime();
	const endMs = periodEnd.getTime();
	const nowMs = at.getTime();

	if (endMs <= startMs || nowMs >= endMs) {
		return 0;
	}

	if (nowMs <= startMs) {
		return amount;
	}

	const length = BigInt(endMs) - BigInt(startMs);
	const scaled = BigInt(exactInteger(amount)) * (BigInt(endMs) - BigInt(nowMs));
	const magnitude = scaled < 0n ? -scaled : scaled;
	const rounded = (2n * magnitude + length) / (2n * length);
	return Number(scaled < 0n ? -rounded : rounded);
};

export const invoiceLineTaxSubject = (
	price: DbPrice,
): InvoiceLineTaxSubject => ({
	productId: addPrefix("products", price.product_id),
	priceId: addPrefix("prices", price.id),
	currency: price.currency,
});

export const pluginInvoiceLineTax = (
	amount: number,
	line: Pick<InvoicePricingLine, "taxRate" | "taxBehavior">,
	subject: InvoiceLineTaxSubject,
	lineTax: InvoiceLineTax,
): LineTax =>
	calculateLineTax(
		{
			amount,
			taxRate: line.taxRate,
			taxBehavior: line.taxBehavior ?? TaxBehavior.EXCLUSIVE,
			...subject,
			customerId: lineTax.customerId,
		},
		lineTax.calculator,
	);

export const roundHalfAwayFromZero = (value: number): number =>
	Math.sign(value) * Math.round(Math.abs(value));

export const bodyValidationError = (detail: string): ApiError => {
	const message = `body: ${detail}.`;
	return new ApiError(message, "VALIDATION_ERROR", 400, {
		param: "body",
		location: "body",
		errors: [{ param: "body", location: "body", message }],
	});
};

export const checkedInvoiceTotals = (totals: InvoiceTotals): InvoiceTotals => {
	if (!Object.values(totals).every((value) => Number.isSafeInteger(value))) {
		throw bodyValidationError(INVOICE_TOTAL_LIMIT_MESSAGE);
	}
	return totals;
};

const itemDiscountOf = (line: InvoicePricingLine): number =>
	Math.max(0, Math.min(line.lineDiscount ?? 0, Math.max(line.amount, 0)));

export const discountableSubtotal = (
	lines: readonly InvoicePricingLine[],
): number =>
	lines.reduce(
		(sum, line) =>
			line.discountable && line.amount > 0
				? exactInteger(sum + (exactInteger(line.amount) - itemDiscountOf(line)))
				: sum,
		0,
	);

export const priceInvoiceLines = (
	lines: readonly InvoicePricingLine[],
	discountAmount: number,
	lineTax?: InvoiceLineTax,
): InvoicePricing => {
	if (
		lines.some((line) => !Number.isSafeInteger(line.amount)) ||
		!Number.isSafeInteger(discountAmount)
	) {
		throw bodyValidationError(INVOICE_TOTAL_LIMIT_MESSAGE);
	}
	const itemDiscounts = lines.map(itemDiscountOf);
	const invoiceDiscounts = allocateByAmount(
		lines.map((line, index) =>
			line.discountable && line.amount > 0
				? line.amount - (itemDiscounts[index] ?? 0)
				: 0,
		),
		discountAmount,
	);
	const allocated = invoiceDiscounts.map(
		(amount, index) => amount + (itemDiscounts[index] ?? 0),
	);

	const nets = lines.map(
		(line, index) => line.amount - (allocated[index] ?? 0),
	);
	const taxAmounts = lines.map((line) => line.fixedTax ?? 0);
	const amountShifts = lines.map((line) => line.fixedShift ?? 0);
	const perLineTaxed = new Set<number>();
	lines.forEach((line, index) => {
		if (line.fixedTax !== undefined) return;
		const net = nets[index] ?? 0;
		const taxed =
			lineTax && line.taxSubject
				? pluginInvoiceLineTax(net, line, line.taxSubject, lineTax)
				: line.taxBehavior === TaxBehavior.INCLUSIVE
					? inclusiveLineTax(net, line.taxRate)
					: undefined;
		if (!taxed) return;
		taxAmounts[index] = taxed.taxAmount;
		amountShifts[index] = net - taxed.amount;
		perLineTaxed.add(index);
	});
	const indexesByRate = new Map<number, number[]>();
	lines.forEach((line, index) => {
		if (
			line.fixedTax !== undefined ||
			line.taxRate <= 0 ||
			perLineTaxed.has(index)
		)
			return;
		const basisPoints = percentToBasisPoints(line.taxRate);
		indexesByRate.set(basisPoints, [
			...(indexesByRate.get(basisPoints) ?? []),
			index,
		]);
	});
	const denominator = BigInt(BASIS_POINTS_DENOMINATOR);
	const half = denominator / 2n;
	for (const [rate, indexes] of indexesByRate) {
		const scaled = indexes.map(
			(index) => BigInt(nets[index] ?? 0) * BigInt(rate),
		);
		const floors = scaled.map(
			(value) => value / denominator - (value % denominator < 0n ? 1n : 0n),
		);
		const scaledTotal = scaled.reduce((sum, value) => sum + value, 0n);
		const magnitude = scaledTotal < 0n ? -scaledTotal : scaledTotal;
		const rounded =
			((magnitude + half) / denominator) * (scaledTotal < 0n ? -1n : 1n);
		let remaining = Number(
			rounded - floors.reduce((sum, value) => sum + value, 0n),
		);
		const byRemainder = scaled
			.map((value, position) => ({
				position,
				remainder: value - (floors[position] ?? 0n) * denominator,
			}))
			.sort((a, b) =>
				a.remainder === b.remainder
					? a.position - b.position
					: a.remainder > b.remainder
						? -1
						: 1,
			);
		indexes.forEach((index, position) => {
			taxAmounts[index] = Number(floors[position] ?? 0n);
		});
		for (const { position, remainder } of byRemainder) {
			if (remaining <= 0 || remainder === 0n) break;
			const index = indexes[position]!;
			taxAmounts[index] = (taxAmounts[index] ?? 0) + 1;
			remaining -= 1;
		}
		if (indexes.some((index) => !Number.isSafeInteger(taxAmounts[index]))) {
			throw bodyValidationError(LINE_TAX_LIMIT_MESSAGE);
		}
	}
	const priced = lines.map((line, index) => ({
		amount: line.amount - (amountShifts[index] ?? 0),
		discount_amount: allocated[index] ?? 0,
		tax_amount: taxAmounts[index] ?? 0,
	}));
	const subtotal = priced.reduce((sum, line) => sum + BigInt(line.amount), 0n);
	const discount = priced.reduce(
		(sum, line) => sum + BigInt(line.discount_amount),
		0n,
	);
	const tax = priced.reduce((sum, line) => sum + BigInt(line.tax_amount), 0n);
	const totals = {
		subtotal: Number(subtotal),
		discount: Number(discount),
		tax: Number(tax),
		total: Number(subtotal - discount + tax),
	};
	if (!Object.values(totals).every(Number.isSafeInteger))
		throw bodyValidationError(INVOICE_TOTAL_LIMIT_MESSAGE);
	return { lines: priced, ...totals };
};

export type PricedInvoiceLines = {
	lines: InvoicePricingLine[];
	pricing: InvoicePricing;
};

export const priceInvoiceLinesWithoutNegativeTax = (
	lines: readonly InvoicePricingLine[],
	discountAmount: number,
	lineTax?: InvoiceLineTax,
): PricedInvoiceLines => {
	const pricing = priceInvoiceLines(lines, discountAmount, lineTax);
	let shortfall = -pricing.tax;
	if (shortfall <= 0) return { lines: [...lines], pricing };
	const adjusted = lines.map((line, index) => {
		const tax = pricing.lines[index]?.tax_amount ?? 0;
		const shifted = Math.min(shortfall, Math.max(-tax, 0));
		shortfall -= shifted;
		const pluginShift =
			line.amount - (pricing.lines[index]?.amount ?? line.amount);
		return {
			...line,
			amount: line.amount - shifted,
			fixedTax: tax + shifted,
			...(pluginShift !== 0 && { fixedShift: pluginShift }),
		};
	});
	return {
		lines: adjusted,
		pricing: priceInvoiceLines(adjusted, discountAmount, lineTax),
	};
};

export const netAmountByKey = (
	lines: readonly InvoicePricingLine[],
	keyOf: (line: InvoicePricingLine) => string,
): Map<string, { net: number; line: InvoicePricingLine }> => {
	const pricing = priceInvoiceLines(lines, 0);
	const net = new Map<string, { net: number; line: InvoicePricingLine }>();
	lines.forEach((line, index) => {
		const key = keyOf(line);
		const entry = net.get(key);
		net.set(key, {
			net: exactInteger(
				(entry?.net ?? 0) +
					(line.amount - (pricing.lines[index]?.discount_amount ?? 0)),
			),
			line: entry?.line ?? line,
		});
	});
	return net;
};

export const discountCoversPeriod = (
	discount: DbDiscount,
	firstApplied: DiscountFirstApplied,
	periodStart: Date,
	subscription: DbSubscription,
): boolean => {
	if (discount.duration === "FOREVER") return true;
	if (discount.duration === "REPEATING") {
		return (
			periodStart.getTime() <
			addZonedMonths(
				firstApplied.at,
				discount.duration_in_months ?? 0,
				subscription.billing_time_zone,
				firstApplied.periodStart
					? (subscription.billing_cycle_anchor ?? firstApplied.at)
					: firstApplied.at,
			).getTime()
		);
	}
	return periodStart.getTime() <= firstApplied.at.getTime();
};
