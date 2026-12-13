import { Currency, TaxBehavior } from "@senly/shared";
import fc from "fast-check";
import { expect, test } from "vitest";

import { priceInvoiceLines } from "@/core/db/adapters/internal/invoice-pricing";
import { billingFuzzSeed } from "@/test-support/billing-fuzz";

const line = fc.record({
	unitAmount: fc.oneof(
		fc.constantFrom(0, 1, 4, 49, 50, 51, 333, 2_147_483_647),
		fc.integer({ min: 0, max: 5_000_000_000_000 }),
	),
	quantity: fc.integer({ min: 1, max: 100 }),
	credit: fc.boolean(),
	discountable: fc.boolean(),
	discountBps: fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 10_000 })),
	taxBps: fc.oneof(
		fc.constantFrom(0, 1, 750, 755, 1_600, 5_000, 6_000, 10_000),
		fc.integer({ min: 0, max: 10_000 }),
	),
	taxBehavior: fc.constantFrom(TaxBehavior.EXCLUSIVE, TaxBehavior.INCLUSIVE),
});

const invoice = fc.record({
	currency: fc.constantFrom(Currency.KES, Currency.USD),
	lines: fc.array(line, { minLength: 2, maxLength: 8 }),
	discount: fc.oneof(
		fc.constantFrom(0, 1, 17, Number.MAX_SAFE_INTEGER),
		fc.integer({ min: 1, max: 1_000_000_000_000 }),
	),
});

const sum = (values: bigint[]) => values.reduce((a, b) => a + b, 0n);

const round = (value: bigint, divisor: bigint) => {
	const magnitude = value < 0n ? -value : value;
	const extra = (magnitude % divisor) * 2n >= divisor ? 1n : 0n;
	return (value < 0n ? -1n : 1n) * (magnitude / divisor + extra);
};

const discountShares = (weights: bigint[], requested: bigint) => {
	const base = sum(weights);
	if (requested >= base) return weights;
	const quotas = weights.map((weight) => weight * requested);
	const extra = requested - sum(quotas.map((quota) => quota / base));
	return quotas.map((quota, index) => {
		const rank = quotas.filter((other, position) =>
			position < index
				? other % base >= quota % base
				: other % base > quota % base,
		).length;
		return quota / base + (rank < extra ? 1n : 0n);
	});
};

test("line discounts, invoice discounts and mixed VAT preserve each invoice's exact total", () => {
	fc.assert(
		fc.property(invoice, ({ currency, lines, discount }) => {
			const amounts = lines.map(
				({ unitAmount, quantity, credit }) =>
					BigInt(credit ? -unitAmount : unitAmount) * BigInt(quantity),
			);
			const items = lines.map(({ discountBps, credit }, index) =>
				credit ? 0n : (amounts[index]! * BigInt(discountBps)) / 10_000n,
			);
			const shares = discountShares(
				lines.map(({ discountable, credit }, index) =>
					discountable && !credit ? amounts[index]! - items[index]! : 0n,
				),
				BigInt(discount),
			);
			const priced = priceInvoiceLines(
				lines.map(({ taxBps, taxBehavior, discountable }, index) => ({
					amount: Number(amounts[index]),
					taxRate: taxBps / 100,
					taxBehavior,
					discountable,
					lineDiscount: Number(items[index]),
					taxSubject: {
						currency,
						productId: `prod_${index}`,
						priceId: `price_${index}`,
					},
				})),
				discount,
			);
			const exclusive = new Map<number, { base: bigint; tax: bigint }>();
			let included = 0n;
			expect(priced.lines).toHaveLength(lines.length);
			lines.forEach(({ taxBps, taxBehavior }, index) => {
				const result = priced.lines[index]!;
				const reduction = items[index]! + shares[index]!;
				const net = amounts[index]! - reduction;
				expect(BigInt(result.discount_amount)).toBe(reduction);
				if (taxBehavior === TaxBehavior.INCLUSIVE) {
					const tax = net - round(net * 10_000n, 10_000n + BigInt(taxBps));
					included += tax;
					expect(BigInt(result.tax_amount)).toBe(tax);
					expect(BigInt(result.amount)).toBe(amounts[index]! - tax);
				} else {
					const group = exclusive.get(taxBps) ?? { base: 0n, tax: 0n };
					group.base += net;
					group.tax += BigInt(result.tax_amount);
					exclusive.set(taxBps, group);
					const error =
						BigInt(result.tax_amount) * 10_000n - net * BigInt(taxBps);
					expect(error > -10_000n && error < 10_000n).toBe(true);
					expect(BigInt(result.amount)).toBe(amounts[index]!);
				}
			});
			let added = 0n;
			for (const [rate, group] of exclusive) {
				const tax = round(group.base * BigInt(rate), 10_000n);
				expect(group.tax).toBe(tax);
				added += tax;
			}
			const reductions = sum(items) + sum(shares);
			expect(BigInt(priced.subtotal)).toBe(sum(amounts) - included);
			expect(BigInt(priced.discount)).toBe(reductions);
			expect(BigInt(priced.tax)).toBe(included + added);
			expect(BigInt(priced.total)).toBe(sum(amounts) - reductions + added);
		}),
		{ seed: billingFuzzSeed(20731), numRuns: 4_000 },
	);
});
