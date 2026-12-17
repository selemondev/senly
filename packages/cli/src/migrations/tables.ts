import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../commands/database";

export const tableExists = async (
	query: QueryFn,
	dialect: SqlDialect,
	name: string,
): Promise<boolean> => {
	const schema = dialect === "postgres" ? "current_schema()" : "database()";
	const result = await query(
		`select count(*) as total from information_schema.tables where table_schema = ${schema} and table_name = '${name}'`,
	);
	return Number(result.rows[0]?.total ?? 0) > 0;
};
