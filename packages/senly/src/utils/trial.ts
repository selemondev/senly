export const subscriptionTrialDays = (
	trialPeriodDays: number | null | undefined,
	prices: ReadonlyArray<{ trial_period_days?: number | null }>,
): number => {
	if (trialPeriodDays != null) return trialPeriodDays;
	let longest = 0;
	for (const price of prices) {
		const days = price.trial_period_days;
		if (days != null && days > longest) longest = days;
	}
	return longest;
};
