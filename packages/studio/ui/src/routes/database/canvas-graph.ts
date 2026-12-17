import type { Edge, Node } from "@xyflow/react";

import type { TableMeta } from "../../../../src/lanes/database/contract";
import { foreignKeyLinks } from "./relationships";

export type TableNode = Node<
	{ table: TableMeta; keys: Set<string>; foreign: Set<string> },
	"table"
>;
export const tableId = (table: TableMeta) =>
	encodeURIComponent(JSON.stringify([table.schema, table.name]));
export const NODE_WIDTH = 288;

export const canvasGraph = (tables: TableMeta[], focus: TableMeta) => {
	const nodes: TableNode[] = tables.map((table) => {
		const foreign = new Set(table.foreignKeys.flatMap((key) => key.columns));
		const keys = new Set([...table.primaryKey, ...foreign]);
		return {
			id: tableId(table),
			type: "table",
			position: { x: 0, y: 0 },
			data: { table, keys, foreign },
			ariaLabel: `${table.schema}.${table.name}`,
			dragHandle: ".canvas-title",
			selected: table === focus,
		};
	});
	const byTable = new Map(nodes.map((node) => [node.data.table, node]));
	const edges: Edge[] = [];
	const outgoing = new Set<string>();
	const adjacent = new Map(nodes.map((node) => [node, new Set<TableNode>()]));
	for (const { source, key, target } of foreignKeyLinks(tables)) {
		const from = byTable.get(source);
		const to = target && byTable.get(target);
		if (!from || !to) continue;
		if (source === focus) outgoing.add(to.id);
		adjacent.get(from)?.add(to);
		adjacent.get(to)?.add(from);
		key.columns.forEach((column, index) => {
			const referenced = key.referencedColumns[index];
			if (referenced === undefined) return;
			to.data.keys.add(referenced);
			edges.push({
				id: encodeURIComponent(JSON.stringify([from.id, key.name, index])),
				source: from.id,
				selectable: false,
				target: to.id,
				sourceHandle: column,
				targetHandle: referenced,
				ariaLabel: `${from.ariaLabel}.${column} references ${to.ariaLabel}.${referenced}`,
			});
		});
	}
	const origin = byTable.get(focus);
	if (origin) {
		const neighbors = adjacent.get(origin);
		if (neighbors)
			adjacent.set(
				origin,
				new Set(
					[...neighbors].sort(
						(a, b) => Number(outgoing.has(b.id)) - Number(outgoing.has(a.id)),
					),
				),
			);
	}
	const ordered: TableNode[] = [];
	const seen = new Set<TableNode>();
	for (const start of origin ? [origin, ...nodes] : nodes) {
		if (seen.has(start)) continue;
		seen.add(start);
		const queue = [start];
		for (const current of queue) {
			ordered.push(current);
			for (const neighbor of adjacent.get(current) ?? []) {
				if (!seen.has(neighbor)) {
					seen.add(neighbor);
					queue.push(neighbor);
				}
			}
		}
	}
	const lanes = Math.max(1, Math.ceil(Math.sqrt(nodes.length) / 2));
	const top = new Map<number, number>(),
		bottom = new Map<number, number>();
	const columns = Array.from(
		{ length: 2 * lanes + 1 },
		(_, i) => i - lanes,
	).sort((a, b) => Math.abs(a) - Math.abs(b));
	const extent = (lane: number) =>
		(top.get(lane) ?? 0) + (bottom.get(lane) ?? 0);
	for (const [i, node] of ordered.entries()) {
		const height =
			80 +
			28 *
				Math.min(
					node.data.table.columns.length,
					Math.max(4, node.data.keys.size),
				);
		const near = origin && adjacent.get(origin)?.has(node);
		const lane =
			i === 0
				? 0
				: near
					? i % 2 === 1
						? 1
						: -1
					: columns.reduce(
							(best, next) => (extent(next) < extent(best) ? next : best),
							0,
						);
		const above = top.get(lane) ?? 0,
			below = bottom.get(lane) ?? 0;
		const y =
			above === 0 && below === 0
				? -height / 2
				: above < below
					? -above - height
					: below;
		node.position = { x: lane * (NODE_WIDTH + 100), y };
		top.set(
			lane,
			Math.max(above, -y + 52, i === 0 && nodes.length > 5 ? 450 : 0),
		);
		bottom.set(
			lane,
			Math.max(below, y + height + 52, i === 0 && nodes.length > 5 ? 450 : 0),
		);
	}
	return { nodes, edges };
};
