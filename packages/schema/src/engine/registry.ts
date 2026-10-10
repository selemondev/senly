import { stringLiteral } from "./generators/literals.js";
import type { Dialect, SchemaOwner, TableIR } from "./ir.js";
import { quoteIdentifier } from "./validators/identifiers.js";

export const REGISTRY_TABLE = "senly_tables";

export const ownerKey = (owner: SchemaOwner | undefined): string | null => {
	if (!owner || owner.kind === "app") return "app";
	if (owner.kind === "plugin") return `plugin:${owner.name}`;
	return null;
};

export const registrySQL = (
	dialect: Dialect,
	tables: readonly TableIR[],
): string[] => {
	const table = quoteIdentifier(dialect, REGISTRY_TABLE);
	const name = quoteIdentifier(dialect, "table_name");
	const owner = quoteIdentifier(dialect, "owner");
	const incoming = quoteIdentifier(dialect, "incoming");
	const create =
		dialect === "mysql"
			? `create table if not exists ${table} (${name} varchar(64) not null, ${owner} varchar(128) not null, primary key (${name})) engine=InnoDB default character set=utf8mb4 collate=utf8mb4_0900_bin;`
			: `create table if not exists ${table} (${name} varchar(64) not null, ${owner} varchar(128) not null, primary key (${name}));`;
	const upserts = tables.flatMap((entry) => {
		const key = ownerKey(entry.owner);
		if (key === null) return [];
		const values = `(${stringLiteral(dialect, entry.name)}, ${stringLiteral(dialect, key)})`;
		return [
			dialect === "mysql"
				? `insert into ${table} (${name}, ${owner}) values ${values} as ${incoming} on duplicate key update ${owner} = ${incoming}.${owner};`
				: `insert into ${table} (${name}, ${owner}) values ${values} on conflict (${name}) do update set ${owner} = excluded.${owner} where ${table}.${owner} is distinct from excluded.${owner};`,
		];
	});
	return [create, ...upserts];
};
