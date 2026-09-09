/**
 * Guarded referential actions are lowered through ordinary DML on MySQL.
 * The child mutation trigger then sees the write, matching PostgreSQL.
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
import type { ColumnRef, ReferentialAction, SchemaIR } from "@/engine/ir";

type Guard = "immutable" | "undeletable" | "freeze";

const build = (
	guard: Guard,
	onDelete: ReferentialAction | undefined,
	onUpdate?: "cascade" | "set_null" | "restrict" | "no_action",
): SchemaIR => {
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
			if (onDelete) fk = fk.onDelete(onDelete as never);
			if (onUpdate) fk = fk.onUpdate(onUpdate as never);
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
	return buildSchema({ tables: { parent, child } });
};

describe("guarded referential actions", () => {
	it.each([
		["immutable", "cascade"],
		["immutable", "set_null"],
		["undeletable", "cascade"],
		["freeze", "cascade"],
		["freeze", "set_null"],
	] as const)(
		"%s + on delete %s compiles through MySQL emulation",
		(guard, action) => {
			const schema = build(guard, action);
			const sql = generateSQL({ dialect: "mysql", schema }).sql.join("\n");
			expect(sql).toContain("create trigger");
			expect(sql).toContain("before delete on `parent`");
		},
	);

	it.each(["cascade", "set_null"] as const)(
		"immutable + on update %s compiles through MySQL emulation",
		(action) => {
			const schema = build("immutable", undefined, action);
			const sql = generateSQL({ dialect: "mysql", schema }).sql.join("\n");
			expect(sql).toContain("before update on `parent`");
		},
	);

	it.each(["restrict", "no_action"] as const)(
		"non-writing action %s needs no emulation trigger",
		(action) => {
			const schema = build("immutable", action);
			const sql = generateSQL({ dialect: "mysql", schema }).sql.join("\n");
			expect(sql).not.toContain("before delete on `parent`");
		},
	);
});
