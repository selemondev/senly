import type {
	TableMeta,
	ForeignKeyMeta,
} from "../../../../src/lanes/database/contract";

export const schemaNames = (tables: TableMeta[]): string[] =>
	Array.from(new Set(tables.map((table) => table.schema))).sort((a, b) =>
		a.localeCompare(b),
	);

export const diagramTable = (
	tables: TableMeta[],
	schema: string | undefined,
	focus: string | undefined,
): TableMeta | undefined => {
	const current = schema ?? schemaNames(tables)[0];
	const candidates = tables.filter((t) => t.schema === current);
	return focus === undefined
		? (candidates.find((t) => t.foreignKeys.length > 0) ?? candidates[0])
		: candidates.find((t) => t.name === focus);
};

type Relationship = {
	key: ForeignKeyMeta;
	incoming: boolean;
	other: TableMeta | undefined;
};

export const foreignKeyLinks = (tables: TableMeta[]) => {
	const names = new Map(
		tables.map((table) => [table.schema + "." + table.name, table]),
	);
	const links: {
		source: TableMeta;
		key: ForeignKeyMeta;
		target: TableMeta | undefined;
	}[] = [];
	for (const source of tables) {
		for (const key of source.foreignKeys) {
			const target =
				names.get(source.schema + "." + key.referencedTable) ??
				(key.referencedTable.includes(".")
					? names.get(key.referencedTable)
					: undefined);
			links.push({ source, key, target });
		}
	}
	return links;
};

export const relationships = (
	tables: TableMeta[],
	focus: TableMeta,
): Relationship[] => {
	const result: Relationship[] = [];
	for (const { source, key, target } of foreignKeyLinks(tables)) {
		if (source === focus) result.push({ key, incoming: false, other: target });
		else if (target === focus)
			result.push({ key, incoming: true, other: source });
	}
	return result.sort((a, b) => Number(a.incoming) - Number(b.incoming));
};
