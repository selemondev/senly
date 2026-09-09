/**
 * Complete guard × referential-action × event matrix.
 *
 * MySQL native actions bypass row triggers. Every writing action on a guarded
 * child is therefore lowered to parent-trigger DML.
 */
import { describe, expect, it } from "vitest";

import { column } from "@/builder/column";
import {
	foreignKey,
	freezeWhen,
	immutable,
	undeletable,
} from "@/builder/constraints";
import { defineTable } from "@/builder/table";
import { buildSchema } from "@/engine/compiler";
import { generateSQL } from "@/engine/generators/sql";
import type { ColumnRef, ReferentialAction } from "@/engine/ir";

type GuardName = "immutable" | "undeletable" | "freezeWhen";
type Event = "delete" | "update";

const ACTIONS = [
	"cascade",
	"set_null",
	"restrict",
	"no_action",
] as const satisfies readonly ReferentialAction[];

const writePerformed = (
	action: ReferentialAction,
	event: Event,
): "delete" | "update" | "none" => {
	if (action === "cascade") return event === "delete" ? "delete" : "update";
	if (action === "set_null") return "update";
	return "none";
};

const compile = (
	guard: GuardName,
	action: ReferentialAction,
	event: Event,
): string => {
	const parent = defineTable("parent", { id: column.id() });
	const child = defineTable(
		"child",
		{
			id: column.id(),
			parentId: column.bigint("parent_id"),
			status: column.enum("status", ["OPEN", "SETTLED"], {
				enumName: "child_status",
			}),
		},
		(table) => {
			let fk = foreignKey("child_parent_fk")
				.columns(table.parentId)
				.references(
					(schema) =>
						(schema as unknown as { parent: { id: ColumnRef } }).parent.id,
				);
			fk =
				event === "delete"
					? fk.onDelete(action as never)
					: fk.onUpdate(action as never);
			return [
				fk,
				guard === "immutable"
					? immutable()
					: guard === "undeletable"
						? undeletable()
						: freezeWhen(table.status, ["SETTLED"]),
			];
		},
	);
	const schema = buildSchema({ tables: { parent, child } });
	return generateSQL({ dialect: "mysql", schema }).sql.join("\n");
};

const CELLS = (["immutable", "undeletable", "freezeWhen"] as const).flatMap(
	(guard) =>
		(["delete", "update"] as const).flatMap((event) =>
			ACTIONS.map((action) => {
				const write = writePerformed(action, event);
				return { guard, event, action, expectsEmulation: write !== "none" };
			}),
		),
);

describe("guard × referential action matrix", () => {
	it.each(
		CELLS.map(
			(cell) =>
				[`${cell.guard}/on ${cell.event}/${cell.action}`, cell] as const,
		),
	)("%s", (_label, cell) => {
		const sql = compile(cell.guard, cell.action, cell.event);
		const hasEmulation = sql.includes(`before ${cell.event} on \`parent\``);
		expect(hasEmulation).toBe(cell.expectsEmulation);
	});

	it("covers every representable cell", () => {
		expect(CELLS).toHaveLength(24);
	});
});
