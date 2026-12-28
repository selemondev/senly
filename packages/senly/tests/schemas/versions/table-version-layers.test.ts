import { column, defineTable, foreignKey } from "@senly/schema";
import type { SchemaIR } from "@senly/schema/engine";
import { buildSchema, toSchemaIR } from "@senly/schema/engine";
import { describe, expect, it } from "vitest";

import { SENLY_TABLES_VERSION, senlySchema } from "@/core/db/schema";
import { paymentAttemptFlow } from "@/core/generated/drizzle/pg/enums";
import type { TableVersionLayer } from "@/core/schema-registry";
import {
	compileSchemaAtVersion,
	compileSenlySchemaAtVersion,
	defineTableVersionManifest,
	resolveSenlyTablesAtVersion,
	resolveTablesAtVersion,
} from "@/core/schema-registry";

type CanonicalNode =
	| SchemaIR["tables"][number]
	| SchemaIR["tables"][number]["checks"][number]
	| SchemaIR["tables"][number]["mutationGuard"]
	| undefined;

const canonical = (value: CanonicalNode): string =>
	JSON.stringify(value, (_, entry) =>
		Object.prototype.toString.call(entry) === "[object BigInt]"
			? `${entry}n`
			: entry,
	);

const compiledTablesByName = (schema: SchemaIR) =>
	new Map(schema.tables.map((table) => [table.name, table]));

const requireTable = (tables: SchemaIR["tables"], name: string) => {
	const table = tables.find((candidate) => candidate.name === name);
	if (!table) throw new Error(`Missing compiled table '${name}'`);
	return table;
};

describe("the running pin", () => {
	it("offers provider checkout flows in the registry and Drizzle after the December release", () => {
		const flows = (version: string) =>
			requireTable(
				compileSenlySchemaAtVersion(version).tables,
				"payment_attempts",
			).columns.flow?.enumValues;
		const original = ["PUSH_PROMPT", "PAYER_TRANSFER", "UNSOLICITED"];
		const expanded = [...original, "HOSTED", "POPUP"];
		expect(flows("2026-11-26")).toEqual(original);
		expect(flows(SENLY_TABLES_VERSION)).toEqual(expanded);
		expect(paymentAttemptFlow.enumValues).toEqual(expanded);
	});

	it("resolves to the exact table set of the authoritative definition", () => {
		const resolved = resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION);
		const resolvedSchema = compileSenlySchemaAtVersion(SENLY_TABLES_VERSION);
		const authoritativeSchema = toSchemaIR(senlySchema);

		expect(Object.keys(resolved.tables).length).toBe(
			authoritativeSchema.tables.length,
		);
		expect(resolvedSchema.tables.length).toBe(
			authoritativeSchema.tables.length,
		);

		const authoritativeByName = compiledTablesByName(authoritativeSchema);
		for (const table of resolvedSchema.tables) {
			const authoritative = authoritativeByName.get(table.name);
			expect(authoritative).toBeDefined();
			expect(canonical(table)).toBe(canonical(authoritative));
		}
	});
});

describe("the 2026-11-26 release layer", () => {
	it("records audit_logs, benefit_grants, events, operator_approvals, payment_attempts, payment_receipts, provider_network_health, refunds, sequences, subscription_seats, vat_bad_debt_reliefs, and x402_payments from 2026-11-26 and unchanged tables from 2026-08-27", () => {
		const resolved = resolveSenlyTablesAtVersion("2026-11-26");
		for (const [tableName, sourceVersion] of Object.entries(
			resolved.sourceVersionByTableName,
		)) {
			if (
				tableName === "audit_logs" ||
				tableName === "benefit_grants" ||
				tableName === "events" ||
				tableName === "sequences" ||
				tableName === "operator_approvals" ||
				tableName === "payment_attempts" ||
				tableName === "payment_receipts" ||
				tableName === "provider_network_health" ||
				tableName === "refunds" ||
				tableName === "subscription_seats" ||
				tableName === "vat_bad_debt_reliefs" ||
				tableName === "x402_payments"
			) {
				expect(sourceVersion, tableName).toBe("2026-11-26");
			} else {
				expect(sourceVersion, tableName).toBe("2026-08-27");
			}
		}
	});

	it("compiles clean under CURRENT portability rules (no grandfathering)", () => {
		expect(() =>
			buildSchema({
				tables: resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables,
			}),
		).not.toThrow();
	});

	it("the METERED price branch exists (F-1)", () => {
		const compiled = compileSenlySchemaAtVersion(SENLY_TABLES_VERSION);
		const prices = requireTable(compiled.tables, "prices");
		const recurringCheck = prices.checks.find(
			(check) => check.name === "price_recurring_fields_check",
		);
		expect(canonical(recurringCheck)).toContain("METERED");
	});

	it("refunds freeze on SUCCEEDED and credits are immutable (F-2)", () => {
		const compiled = compileSenlySchemaAtVersion(SENLY_TABLES_VERSION);
		const refunds = requireTable(compiled.tables, "refunds");
		expect(refunds.mutationGuard).toBeDefined();
		expect(canonical(refunds.mutationGuard)).toContain("SUCCEEDED");
		const credits = requireTable(compiled.tables, "customer_meter_credits");
		expect(credits.mutationGuard).toBeDefined();
		expect(canonical(credits.mutationGuard)).toContain("immutable");
	});

	it("updatedAt is runtime-maintained on the four money tables (F-3)", () => {
		const compiled = compileSenlySchemaAtVersion(SENLY_TABLES_VERSION);
		for (const tableName of [
			"payment_intents",
			"transactions",
			"subscriptions",
			"payment_receipts",
		]) {
			const table = requireTable(compiled.tables, tableName);
			expect(table.columns.updatedAt?.onUpdate).toEqual({
				kind: "runtime_now",
			});
		}
	});
});

const parentsTable = defineTable("parents", {
	id: column.uuid("id").primaryKey(),
	label: column.text("label").notNull(),
});

const childrenTable = defineTable(
	"children",
	{
		id: column.uuid("id").primaryKey(),
		parentId: column.uuid("parent_id").notNull(),
	},
	(table) => ({
		childrenParentFk: foreignKey("children_parent_id_parents_id_fk")
			.columns(table.parentId)
			.references((schema) => schema.parentsTable!.id!),
	}),
);

const baseLayer: TableVersionLayer = {
	manifest: defineTableVersionManifest({
		version: "2026-08-27",
		added: ["parents", "children"],
	}),
	tables: { parentsTable, childrenTable },
};

describe("overlay resolution across layers", () => {
	const changedParentsTable = defineTable("parents", {
		id: column.uuid("id").primaryKey(),
		label: column.text("label").notNull(),
		note: column.text("note"),
	});

	const changeLayer: TableVersionLayer = {
		manifest: defineTableVersionManifest({
			version: "2026-09-10",
			changed: ["parents"],
		}),
		tables: { parentsTable: changedParentsTable },
	};

	it("newest definition wins; unchanged tables resolve to the earlier layer", () => {
		const resolved = resolveTablesAtVersion(
			[baseLayer, changeLayer],
			"2026-09-10",
		);
		expect(resolved.sourceVersionByTableName).toEqual({
			parents: "2026-09-10",
			children: "2026-08-27",
		});

		const compiled = compileSchemaAtVersion(
			[baseLayer, changeLayer],
			"2026-09-10",
		);
		const parents = requireTable(compiled.tables, "parents");
		expect(Object.keys(parents.columns)).toContain("note");
	});

	it("a pin between releases resolves downward", () => {
		const resolved = resolveTablesAtVersion(
			[baseLayer, changeLayer],
			"2026-09-05",
		);
		expect(resolved.sourceVersionByTableName.parents).toBe("2026-08-27");
	});

	it("layer order in the registry does not matter", () => {
		const resolved = resolveTablesAtVersion(
			[changeLayer, baseLayer],
			"2026-09-10",
		);
		expect(resolved.sourceVersionByTableName.parents).toBe("2026-09-10");
	});

	it("removed tables disappear from that version onward", () => {
		const removalLayer: TableVersionLayer = {
			manifest: defineTableVersionManifest({
				version: "2026-10-01",
				removed: ["children"],
			}),
			tables: {},
		};
		const resolved = resolveTablesAtVersion(
			[baseLayer, removalLayer],
			"2026-10-01",
		);
		expect(Object.keys(resolved.tables)).toEqual(["parentsTable"]);

		const earlierPin = resolveTablesAtVersion(
			[baseLayer, removalLayer],
			"2026-08-27",
		);
		expect(Object.keys(earlierPin.tables).sort()).toEqual([
			"childrenTable",
			"parentsTable",
		]);
	});

	it("renamed tables resolve under the new name with dependents intact", () => {
		const renameLayer: TableVersionLayer = {
			manifest: defineTableVersionManifest({
				version: "2026-10-01",
				renamed: [{ from: "parents", to: "guardians" }],
			}),
			tables: {},
		};
		const compiled = compileSchemaAtVersion(
			[baseLayer, renameLayer],
			"2026-10-01",
		);
		const tableNames = compiled.tables.map((table) => table.name).sort();
		expect(tableNames).toEqual(["children", "guardians"]);

		const children = requireTable(compiled.tables, "children");
		expect(children.foreignKeys[0]?.references.table).toBe("guardians");
	});
});

describe("release validation", () => {
	const expectResolutionError = (
		layers: readonly TableVersionLayer[],
		version: string,
		messagePart: string,
	) => {
		expect(() => resolveTablesAtVersion(layers, version)).toThrow(messagePart);
	};

	it("rejects a table file the manifest does not declare", () => {
		const undeclared: TableVersionLayer = {
			manifest: defineTableVersionManifest({
				version: "2026-09-10",
				changed: [],
			}),
			tables: { parentsTable },
		};
		expectResolutionError(
			[baseLayer, undeclared],
			"2026-09-10",
			"does not declare",
		);
	});

	it("rejects a declared table with no definition", () => {
		const missing: TableVersionLayer = {
			manifest: defineTableVersionManifest({
				version: "2026-09-10",
				changed: ["parents"],
			}),
			tables: {},
		};
		expectResolutionError(
			[baseLayer, missing],
			"2026-09-10",
			"provides no definition",
		);
	});

	it("rejects changing a table that no earlier version defines", () => {
		const phantom = defineTable("phantoms", {
			id: column.uuid("id").primaryKey(),
		});
		const layer: TableVersionLayer = {
			manifest: defineTableVersionManifest({
				version: "2026-09-10",
				changed: ["phantoms"],
			}),
			tables: { phantom },
		};
		expectResolutionError(
			[baseLayer, layer],
			"2026-09-10",
			"does not exist in any earlier version",
		);
	});

	it("rejects adding a table that already exists", () => {
		const layer: TableVersionLayer = {
			manifest: defineTableVersionManifest({
				version: "2026-09-10",
				added: ["parents"],
			}),
			tables: { parentsTable },
		};
		expectResolutionError([baseLayer, layer], "2026-09-10", "already exists");
	});

	it("rejects removing a table that does not exist", () => {
		const layer: TableVersionLayer = {
			manifest: defineTableVersionManifest({
				version: "2026-09-10",
				removed: ["phantoms"],
			}),
			tables: {},
		};
		expectResolutionError(
			[baseLayer, layer],
			"2026-09-10",
			"does not exist in any earlier version",
		);
	});

	it("rejects a no-op change (identical to the previous version)", () => {
		const identicalParents = defineTable("parents", {
			id: column.uuid("id").primaryKey(),
			label: column.text("label").notNull(),
		});
		const layer: TableVersionLayer = {
			manifest: defineTableVersionManifest({
				version: "2026-09-10",
				changed: ["parents"],
			}),
			tables: { parentsTable: identicalParents },
		};
		expectResolutionError([baseLayer, layer], "2026-09-10", "no-op");
	});

	it("rejects two releases on the same date", () => {
		const duplicate: TableVersionLayer = {
			manifest: defineTableVersionManifest({
				version: "2026-08-27",
				added: [],
			}),
			tables: {},
		};
		expectResolutionError(
			[baseLayer, duplicate],
			"2026-08-27",
			"more than once",
		);
	});

	it("rejects a release with a non-zero-padded date", () => {
		const badDate: TableVersionLayer = {
			manifest: defineTableVersionManifest({
				version: "2026-7-3",
				changed: [],
			}),
			tables: {},
		};
		expectResolutionError([baseLayer, badDate], "2026-09-10", "zero-padded");
	});

	it("rejects a release with a calendar-invalid date", () => {
		const badDate: TableVersionLayer = {
			manifest: defineTableVersionManifest({
				version: "2026-02-31",
				changed: [],
			}),
			tables: {},
		};
		expectResolutionError([baseLayer, badDate], "2026-02-28", "zero-padded");
	});
});
