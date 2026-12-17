import { expect, it } from "vitest";

import type { TableMeta } from "../../src/lanes/database/contract";
import { canvasGraph } from "../src/routes/database/canvas-graph";
import { columnType } from "../src/routes/database/column-type";
import {
	diagramTable,
	relationships,
} from "../src/routes/database/relationships";

const table = (
	schema: string,
	name: string,
	targets: string[] = [],
): TableMeta => ({
	schema,
	name,
	columns: [],
	primaryKey: [],
	indexes: [],
	approximateRowCount: null,
	senlyOwned: false,
	foreignKeys: targets.map((referencedTable, index) => ({
		name: "fk" + index,
		columns: ["account", "owner"],
		referencedTable,
		referencedColumns: ["tenant", "id"],
		onDelete: null,
		onUpdate: null,
	})),
});

it("keeps the chosen schema and never substitutes another table for a missing selection", () => {
	const isolated = table("app", "notes");
	const linked = table("app", "orders", ["customers"]);
	const tables = [isolated, linked, table("billing", "customers")];
	expect(diagramTable([], undefined, undefined)).toBeUndefined();
	expect(diagramTable([isolated], undefined, undefined)?.name).toBe("notes");
	expect(diagramTable(tables, undefined, undefined)?.name).toBe("orders");
	expect(diagramTable(tables, "app", "customers")).toBeUndefined();
	expect(relationships(tables, isolated)).toEqual([]);
});

it("keeps composite keys paired, resolves qualified names and shows a self reference once", () => {
	const people = table("app", "people", ["people", "audit.records", "missing"]);
	const tables = [
		people,
		table("audit", "records"),
		table("audit", "people"),
		table("audit", "orders", ["people", "app.people"]),
	];
	const edges = relationships(tables, people);
	expect(
		edges.map(({ incoming, other }) => [incoming, other?.schema, other?.name]),
	).toEqual([
		[false, "app", "people"],
		[false, "audit", "records"],
		[false, undefined, undefined],
		[true, "audit", "orders"],
	]);
	expect(edges.at(-1)?.key).toMatchObject({
		columns: ["account", "owner"],
		referencedColumns: ["tenant", "id"],
	});
});

it("shows declared column lengths once and omits MySQL storage limits", () => {
	expect(columnType({ dataType: "varchar(36)", maxLength: 36 })).toBe(
		"varchar(36)",
	);
	expect(columnType({ dataType: "enum", maxLength: 13 })).toBe("enum");
	expect(columnType({ dataType: "text", maxLength: 65535 })).toBe("text");
	expect(columnType({ dataType: "character varying", maxLength: 20 })).toBe(
		"character varying(20)",
	);
	expect(columnType({ dataType: "character varying", maxLength: null })).toBe(
		"character varying",
	);
});

it("places disconnected tables separately and draws one line per column of a composite key", () => {
	const orders = table("app", "orders", ["billing.people"]);
	const people = table("billing", "people");
	const { nodes, edges } = canvasGraph(
		[table("app", "notes"), table("app", "people"), orders, people],
		orders,
	);
	expect(new Set(nodes.map((node) => JSON.stringify(node.position))).size).toBe(
		4,
	);
	expect(edges.map((edge) => edge.ariaLabel)).toEqual([
		"app.orders.account references billing.people.tenant",
		"app.orders.owner references billing.people.id",
	]);
});
