import { Currency, Model, TransformQuantityRound } from "@senly/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
	meteredLineAmount,
	meteredRemainder,
} from "@/core/db/adapters/internal/usage-math";
import type { DbPrice } from "@/core/types/db/schema/db";
import { billingFuzzSeed } from "@/test-support/billing-fuzz";
import { partialFake } from "@/test-support/partial-fake";

const max = Number.MAX_SAFE_INTEGER;
const currency = fc.constantFrom(Currency.KES, Currency.USD);
const rounding = fc.constantFrom(...Object.values(TransformQuantityRound));
const size = fc.integer({ min: 1, max: 2_147_483_647 });

type Plan = {
	currency: Currency;
	size: number;
	round: TransformQuantityRound;
	rate: number;
};

const priceFor = (plan: Plan) =>
	partialFake<DbPrice>({
		id: "package",
		model: Model.PACKAGE,
		currency: plan.currency,
		unit_amount: plan.rate,
		transform_quantity_divide_by: plan.size,
		transform_quantity_round: plan.round,
	});

const packageCount = (units: bigint, plan: Plan): bigint => {
	const divisor = BigInt(plan.size);
	switch (plan.round) {
		case TransformQuantityRound.DOWN:
			return units / divisor;
		case TransformQuantityRound.UP:
			return (units + divisor - 1n) / divisor;
		case TransformQuantityRound.NEAREST:
			return (2n * units + divisor) / (2n * divisor);
	}
};

const quantityAndSize = fc.oneof(
	fc.record({ units: fc.integer({ min: 0, max }), size }),
	fc
		.record({
			size,
			packages: fc.nat(4_000_000),
			half: fc.boolean(),
			offset: fc.constantFrom(-1, 0, 1),
		})
		.map(({ size, packages, half, offset }) => ({
			size,
			units: Math.max(
				0,
				size * packages + (half ? Math.floor(size / 2) : 0) + offset,
			),
		})),
	fc.record({
		size: fc.integer({ min: 1, max: 100 }),
		units: fc.integer({ min: max - 1000, max }),
	}),
);

describe("package billing", () => {
	it("matches integer pricing up to 2^53 - 1 units and refuses unsafe charges", () => {
		fc.assert(
			fc.property(
				quantityAndSize,
				fc.record({
					currency,
					round: rounding,
					rate: fc.oneof(fc.nat(1_000_000), fc.constantFrom(0, 1, 2, max)),
				}),
				({ size, units }, options) => {
					const plan = { ...options, size };
					const packages = packageCount(BigInt(units), plan);
					const amount = packages * BigInt(plan.rate);
					const bill = () =>
						meteredLineAmount(priceFor(plan), units, undefined);
					if (amount > BigInt(max)) {
						expect(bill).toThrow(/cannot be billed exactly/);
					} else {
						expect(bill()).toEqual({
							quantity: Number(packages),
							unitAmount: plan.rate,
							amount: Number(amount),
						});
					}
				},
			),
			{ seed: billingFuzzSeed(29013), numRuns: 10_000 },
		);
	});

	it("credits usage once and bills only the unpaid packages at each threshold and renewal", () => {
		const plan = fc.record({
			currency,
			round: rounding,
			size: fc.integer({ min: 1, max: 1000 }),
			rate: fc.integer({ min: 1, max: 10000 }),
			threshold: fc.integer({ min: 1, max: 100000 }),
		});
		const batch = fc.record({ units: fc.nat(2000), credits: fc.nat(1000) });
		fc.assert(
			fc.property(
				plan,
				fc.array(batch, { maxLength: 24 }),
				(price, batches) => {
					const dbPrice = priceFor(price);
					const covered = { usage: 0, credited: 0, amount: 0 };
					let totalUsage = 0;
					let creditsUsed = 0;
					let paidPackages = 0n;
					for (let index = 0; index <= batches.length; index++) {
						const { units, credits } = batches[index] ?? {
							units: 0,
							credits: 0,
						};
						totalUsage += units;
						creditsUsed += Math.min(units, credits);
						const cumulative = packageCount(
							BigInt(totalUsage - creditsUsed),
							price,
						);
						const due = (cumulative - paidPackages) * BigInt(price.rate);
						const line = meteredRemainder(
							dbPrice,
							undefined,
							covered,
							totalUsage - covered.usage,
							creditsUsed - covered.credited,
						);
						expect(BigInt(line.amount)).toBe(due);
						expect(BigInt(line.quantity)).toBe(cumulative - paidPackages);
						if (index === batches.length || due >= BigInt(price.threshold)) {
							covered.usage = totalUsage;
							covered.credited = creditsUsed;
							covered.amount += line.amount;
							paidPackages = cumulative;
							expect(
								meteredRemainder(dbPrice, undefined, covered, 0, 0).amount,
							).toBe(0);
						}
					}
					expect(BigInt(covered.amount)).toBe(
						packageCount(BigInt(totalUsage - creditsUsed), price) *
							BigInt(price.rate),
					);
				},
			),
			{ seed: billingFuzzSeed(78102), numRuns: 5_000 },
		);
	});
});
