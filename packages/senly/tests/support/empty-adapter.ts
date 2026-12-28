import type { DBAdapter } from "@/core/types/db/adapter";
const unexpectedWrite = async (): Promise<never> => {
	throw new Error("Unexpected database write during startup");
};
export function emptyAdapterFactory(): DBAdapter {
	const adapter: DBAdapter = {
		id: "empty",
		create: unexpectedWrite,
		update: unexpectedWrite,
		updateMany: unexpectedWrite,
		updateEach: unexpectedWrite,
		delete: unexpectedWrite,
		deleteMany: unexpectedWrite,
		increment: unexpectedWrite,
		findOne: async () => null,
		findMany: async () => [],
		count: async () => 0,
		countBy: async () => [],
		sumBy: async () => [],
		sumByBucket: async () => [],
		sumEach: async ({ sums }) => sums.map(() => 0),
		selectRows: async () => [],
		now: async () => new Date(),
		transaction: (callback) => callback(adapter),
	};
	return adapter;
}
