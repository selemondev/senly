import {
	hashPayerWindow,
	missingPayerHashes,
	PAYER_HASH_BATCH,
	PAYMENT_METHODS,
} from "../payer-hash";
import type { MigrationStep } from "../step";

export const payerHashes: MigrationStep = {
	id: "2026-11-24-04-payer-hashes",
	position: "before_diff",
	tables: [PAYMENT_METHODS],
	window: { table: PAYMENT_METHODS, size: PAYER_HASH_BATCH },
	statements: () => [],
	keyedWrites: (dialect, window, instanceSecret) =>
		window === null
			? []
			: [
					{
						done: async (query) =>
							(await missingPayerHashes(query, dialect, window)) === 0,
						run: async (query) => {
							await hashPayerWindow(
								query,
								dialect,
								instanceSecret,
								window,
								"missing",
							);
						},
					},
				],
	isApplied: async (query, dialect) => {
		const schema = dialect === "postgres" ? "current_schema()" : "database()";
		const column = await query(
			`select count(*) as total from information_schema.columns where table_schema = ${schema} and table_name = '${PAYMENT_METHODS}' and column_name = 'payer_hash'`,
		);
		if (Number(column.rows[0]?.total ?? 0) === 0) return false;
		const missing = await query(
			`select count(*) as total from ${PAYMENT_METHODS} where payer_hash is null`,
		);
		return Number(missing.rows[0]?.total ?? 0) === 0;
	},
};
