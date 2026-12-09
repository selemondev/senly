let savepointSequence = 0;

export const createSavepointRunner =
	<Result>(execute: (statement: string) => Promise<Result>) =>
	async <R>(fn: () => Promise<R>): Promise<R> => {
		savepointSequence += 1;
		const name = `senly_sp_${savepointSequence}`;
		await execute(`savepoint ${name}`);
		let result: R;
		try {
			result = await fn();
		} catch (error) {
			await execute(`rollback to savepoint ${name}`).catch(() => undefined);
			throw error;
		}
		await execute(`release savepoint ${name}`);
		return result;
	};
