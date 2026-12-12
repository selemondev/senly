export const largestRemainderSplit = (
	total: number,
	weights: readonly number[],
): number[] => {
	if (
		!Number.isSafeInteger(total) ||
		total < 0 ||
		weights.some((weight) => !Number.isSafeInteger(weight) || weight < 0)
	) {
		throw new RangeError(
			"Allocation totals and weights must be non-negative safe integers",
		);
	}
	const sumWeights = weights.reduce((sum, weight) => sum + BigInt(weight), 0n);
	if (sumWeights <= 0) {
		return weights.map(() => 0);
	}
	const quotas = weights.map((weight) => {
		const numerator = BigInt(total) * BigInt(weight);
		return {
			base: Number(numerator / sumWeights),
			remainder: numerator % sumWeights,
		};
	});
	const allocated = quotas.reduce((sum, quota) => sum + quota.base, 0);
	const leftover = total - allocated;
	const byRemainder = quotas
		.map((quota, index) => ({ index, remainder: quota.remainder }))
		.sort((a, b) =>
			a.remainder === b.remainder
				? a.index - b.index
				: a.remainder > b.remainder
					? -1
					: 1,
		);
	const result = quotas.map((quota) => quota.base);
	for (let unit = 0; unit < leftover; unit += 1) {
		const index = byRemainder[unit]!.index;
		result[index] = result[index]! + 1;
	}
	return result;
};
