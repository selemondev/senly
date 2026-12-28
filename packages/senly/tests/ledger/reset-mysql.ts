import { senlySchema } from "@/core/db/schema";
import type { MySQLHarness } from "@/test-support/mysql-harness";

export const resetLedgerMysql = async ({ connection }: MySQLHarness) => {
	await connection.query("set foreign_key_checks = 0");
	try {
		for (const { name, initialRows } of senlySchema.tables) {
			if (initialRows?.length) continue;
			await connection.query("truncate table ??", [name]);
		}
	} finally {
		await connection.query("set foreign_key_checks = 1");
	}
};
