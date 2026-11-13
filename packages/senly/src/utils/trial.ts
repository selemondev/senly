export const longestTrialPeriodDays = (
	prices: ReadonlyArray<{ trial_period_days?: number | null }>,
): number | null => {
	let longest: number | null = null;
	for (const price of prices) {
		const days = price.trial_period_days;
		if (days != null && (longest === null || days > longest)) longest = days;
	}
	return longest;
};
