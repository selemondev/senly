const checks = new Set<(testName: string) => Promise<void>>();

export const checkAtEveryCaseEnd = (
	check: (testName: string) => Promise<void>,
): (() => void) => {
	checks.add(check);
	return () => {
		checks.delete(check);
	};
};

export const runCaseEndChecks = async (testName: string): Promise<void> => {
	for (const check of checks) await check(testName);
};
