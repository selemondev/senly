/**
 * A DBAdapter stand-in for unit tests with a mocked internal adapter: writes recorded inside
 * `transaction` apply only when its callback resolves, and each commit lists its writes in order.
 */
export const createStagedTransaction = () => {
	let staged: { label: string; apply: () => void }[] | null = null;
	const commits: string[][] = [];

	const write = (label: string, apply: () => void) => {
		if (staged) {
			staged.push({ label, apply });
			return;
		}
		commits.push([label]);
		apply();
	};

	const adapter = {
		transaction: async <R>(fn: (trx: unknown) => Promise<R>): Promise<R> => {
			const pending: { label: string; apply: () => void }[] = [];
			staged = pending;
			try {
				const result = await fn(adapter);
				commits.push(pending.map((entry) => entry.label));
				for (const entry of pending) entry.apply();
				return result;
			} finally {
				staged = null;
			}
		},
	};

	return { adapter, write, commits };
};
