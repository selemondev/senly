import { lifecycles } from "@senly/machines";
import { describe, expect, test } from "vitest";

import { senlySchema } from "@/core/db/schema";

const frozenStatuses = senlySchema.tables.flatMap((table) => {
	const guard = table.mutationGuard;
	if (guard?.predicate.kind !== "old_column_in") return [];
	if (guard.predicate.column !== "status") return [];
	return [
		{
			table: table.name,
			statuses: guard.predicate.values.map(String),
		},
	];
});

const lifecycleFor = (table: string) =>
	Object.entries(lifecycles).find(
		([resource]) => `${resource}s` === table,
	)?.[1];

describe("database terminal freezes against the lifecycles in @senly/machines", () => {
	test("every table that freezes rows by status has a lifecycle", () => {
		expect(frozenStatuses.length).toBeGreaterThan(0);
		expect(
			frozenStatuses
				.filter(({ table }) => !lifecycleFor(table))
				.map(({ table }) => table),
		).toEqual([]);
	});

	test("a status the database freezes has no move out of it in its lifecycle", () => {
		const conflicts = frozenStatuses.flatMap(({ table, statuses }) => {
			const lifecycle = lifecycleFor(table);
			if (!lifecycle) return [];
			return lifecycle
				.graph()
				.states.filter((state) => statuses.includes(state.status))
				.flatMap((state) =>
					state.on.map(
						(edge) =>
							`${table}: ${state.status} --${edge.event}--> ${edge.target}`,
					),
				);
		});

		expect(conflicts).toEqual([]);
	});
});
