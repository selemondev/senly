import { column, defineTable } from "@senly/schema";
import { describe, expect, it } from "vitest";

import {
	TABLE_VERSION_LAYERS,
	type TableVersionLayer,
} from "@/core/schema-registry";
import { SCHEMA_VERSION_REGISTRY } from "@/core/schemas/registry";
import {
	computeSchemaVersionLock,
	readSchemaVersionLock,
} from "@/core/schemas/version-lock";

const initial: TableVersionLayer = {
	manifest: { version: "2026-09-01", added: ["customers"] },
	tables: {
		customers: defineTable("customers", { id: column.uuid("id").primaryKey() }),
	},
};
const release: TableVersionLayer = {
	manifest: { version: "2026-10-01", added: ["invoices"] },
	tables: {
		invoices: defineTable("invoices", { id: column.uuid("id").primaryKey() }),
	},
};
describe("database release immutability", () => {
	it("matches every retained database layer against its committed digest", () => {
		const committed = readSchemaVersionLock();
		expect(committed).not.toBeNull();
		expect(Object.keys(committed ?? {}).sort()).toEqual(
			TABLE_VERSION_LAYERS.map(({ manifest }) => manifest.version).sort(),
		);
		expect(computeSchemaVersionLock()).toEqual(committed);
	});
	it("keeps the August database fingerprint after retirement of its API", () => {
		expect(Object.hasOwn(SCHEMA_VERSION_REGISTRY, "2026-08-27")).toBe(false);
		expect(computeSchemaVersionLock()["2026-08-27"]).toMatch(/^[a-f0-9]{64}$/);
	});
	it("locks new releases independently without rewriting earlier entries", () => {
		const before = computeSchemaVersionLock([initial]);
		const after = computeSchemaVersionLock([initial, release]);
		expect(after).toEqual({
			...before,
			"2026-10-01": expect.stringMatching(/^[a-f0-9]{64}$/),
		});
		expect(computeSchemaVersionLock([release, initial])).toEqual(after);
	});
	it("detects an edit in both the original and inheriting release", () => {
		const before = computeSchemaVersionLock([initial, release]);
		const modified = {
			...initial,
			tables: {
				customers: defineTable("customers", {
					id: column.uuid("id").primaryKey(),
					note: column.text("note"),
				}),
			},
		};
		const after = computeSchemaVersionLock([modified, release]);
		for (const date of ["2026-09-01", "2026-10-01"])
			expect(after[date]).not.toBe(before[date]);
	});
});
