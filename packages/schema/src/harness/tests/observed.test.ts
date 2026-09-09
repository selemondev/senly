/**
 * Pin foreign-key actions, auto-increment state, and character widths in the
 * drift comparator so it cannot silently ignore those differences.
 */
import { describe, expect, it } from "vitest";

import type { Observed } from "@/harness/oracle/observed";
import {
	canonicalType,
	compareObserved,
	formatDifferences,
} from "@/harness/oracle/observed";

const baseTable = (): Observed[string] => ({
	name: "t",
	columns: [
		{
			name: "id",
			rawType: "bigint",
			type: "bigint",
			nullable: false,
			hasDefault: false,
			primaryKey: true,
			autoIncrement: true,
		},
		{
			name: "code",
			rawType: "varchar(191)",
			type: "varchar(191)",
			nullable: true,
			hasDefault: false,
			primaryKey: false,
			autoIncrement: false,
		},
	],
	uniques: [],
	foreignKeys: [
		{
			name: "t_parent_fk",
			columns: ["parent_id"],
			targetTable: "parent",
			targetColumns: ["id"],
			onDelete: "CASCADE",
			onUpdate: "NO ACTION",
		},
	],
	checks: [],
});

const observedOf = (patch: (table: Observed[string]) => void): Observed => {
	const table = baseTable();
	patch(table);
	return { t: table };
};

const clean = observedOf(() => {});

describe("compareObserved", () => {
	it("a clean comparison reports nothing", () => {
		expect(
			compareObserved(
				{ label: "a", observed: clean },
				{ label: "b", observed: clean },
			),
		).toEqual([]);
	});

	it("catches a foreign-key action lowered differently (was invisible)", () => {
		const drifted = observedOf((table) => {
			const fk = table.foreignKeys[0];
			if (fk) fk.onDelete = "RESTRICT";
		});
		const differences = compareObserved(
			{ label: "a", observed: clean },
			{ label: "b", observed: drifted },
		);
		expect(formatDifferences(differences)).toContain("foreign key set differs");
	});

	it("catches an auto-increment difference (was invisible)", () => {
		const drifted = observedOf((table) => {
			const idColumn = table.columns[0];
			if (idColumn) idColumn.autoIncrement = false;
		});
		const differences = compareObserved(
			{ label: "a", observed: clean },
			{ label: "b", observed: drifted },
		);
		expect(formatDifferences(differences)).toContain("auto-increment differs");
	});

	it("catches a varchar width difference (was collapsed)", () => {
		const drifted = observedOf((table) => {
			const code = table.columns[1];
			if (code) {
				code.type = "varchar(200)";
				code.rawType = "varchar(200)";
			}
		});
		const differences = compareObserved(
			{ label: "a", observed: clean },
			{ label: "b", observed: drifted },
		);
		expect(formatDifferences(differences)).toContain("canonical type differs");
	});

	it("still excludes senly_ emulation columns (safe under the reserved prefix)", () => {
		const withEmulation = observedOf((table) => {
			table.columns.push({
				name: "senly_hash_code",
				rawType: "binary(32)",
				type: "binary(32)",
				nullable: true,
				hasDefault: false,
				primaryKey: false,
				autoIncrement: false,
			});
		});
		expect(
			compareObserved(
				{ label: "a", observed: clean },
				{ label: "b", observed: withEmulation },
			),
		).toEqual([]);
	});

	it("excludes only named lowering checks", () => {
		for (const name of ["senly_enum_t_status", "senly_domain_1234abcd"]) {
			const withGeneratedCheck = observedOf((table) => {
				table.checks.push(name);
			});
			expect(
				compareObserved(
					{ label: "a", observed: clean },
					{ label: "b", observed: withGeneratedCheck },
				),
			).toEqual([]);
		}
		const withOtherCheck = observedOf((table) => {
			table.checks.push("senly_something_else");
		});
		expect(
			formatDifferences(
				compareObserved(
					{ label: "a", observed: clean },
					{ label: "b", observed: withOtherCheck },
				),
			),
		).toContain("check constraint set differs");
	});
});

describe("canonicalType", () => {
	it("keeps varchar widths, collapses only the spelling", () => {
		expect(canonicalType("character varying")).toBe("varchar");
		expect(canonicalType("varchar(191)")).toBe("varchar(191)");
		expect(canonicalType("varchar(200)")).toBe("varchar(200)");
	});

	it("keeps the documented cross-target collapses", () => {
		expect(canonicalType("jsonb")).toBe("array-or-json");
		expect(canonicalType("json")).toBe("array-or-json");
		expect(canonicalType("char(36)")).toBe("uuid");
		expect(canonicalType("uuid")).toBe("uuid");
		expect(canonicalType("bigserial")).toBe("bigint");
		expect(canonicalType("tinyint(1)")).toBe("boolean");
		expect(canonicalType("enum('a','b')")).toBe("enum");
		expect(canonicalType("user-defined")).toBe("enum");
	});
});
