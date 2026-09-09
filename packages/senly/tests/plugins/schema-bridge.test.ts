import { column, defineTable } from "@senly/schema";
import { buildSchema, generateSQL } from "@senly/schema/engine";
import { describe, expect, it } from "vitest";

import { pluginSchemasToSchemaPlugins } from "@/core/plugins/schema-bridge";
import { defineSenlyPlugin } from "@/core/plugins/types";
import { customerAuthLinksSchema } from "@/test-support/better-auth-schema";

const linksTable = defineTable("customer_auth_links", {
	id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
	authProvider: column.string("auth_provider", { length: 64 }).notNull(),
	authSubjectId: column.string("auth_subject_id", { length: 255 }).notNull(),
	customerId: column.uuid("customer_id").notNull(),
	createdAt: column.timestamptz("created_at").defaultNow().notNull(),
});

const coreTables = {
	customerSchema: defineTable("customers", {
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		email: column.string("email", { length: 255 }).notNull().unique(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	}),
};

const betterAuth = defineSenlyPlugin({
	id: "better-auth",
	version: "1.0.0",
	schema: { tables: { customerAuthLinks: linksTable } },
});

describe("pluginSchemasToSchemaPlugins", () => {
	it("maps a manifest to a compiler plugin named by its namespace", () => {
		const [compiled] = pluginSchemasToSchemaPlugins([betterAuth]);
		expect(compiled!.name).toBe("betterAuth");
		const tables = compiled!.tables?.(
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			undefined as any,
		) as unknown as Record<string, unknown>;
		expect(tables.customerAuthLinks).toBeDefined();
	});

	it("skips plugins that declare no tables", () => {
		const plugins = pluginSchemasToSchemaPlugins([
			betterAuth,
			defineSenlyPlugin({ id: "discord" }),
		]);
		expect(plugins.map((plugin) => plugin.name)).toEqual(["betterAuth"]);
	});
});

describe("composition through buildSchema", () => {
	const compose = (
		plugins: Parameters<typeof pluginSchemasToSchemaPlugins>[0],
	) =>
		buildSchema({
			tables: coreTables,
			plugins: pluginSchemasToSchemaPlugins(plugins),
		});

	it("compiles plugin tables into the same IR as core tables", () => {
		const ir = compose([betterAuth]);
		const names = ir.tables.map((table) => table.name);
		expect(names).toContain("customers");
		expect(names).toContain("customer_auth_links");
		// Plugin tables come after app tables and carry plugin ownership.
		const links = ir.tables.find(
			(table) => table.name === "customer_auth_links",
		);
		expect(links?.owner).toEqual({ kind: "plugin", name: "betterAuth" });
	});

	it("plugin tables reach generated DDL (the F-A fix, end to end)", () => {
		const ir = compose([betterAuth]);
		const sql = generateSQL({ dialect: "postgres", schema: ir }).sql.join("\n");
		expect(sql).toContain('create table "customer_auth_links"');
		const mysql = generateSQL({ dialect: "mysql", schema: ir }).sql.join("\n");
		expect(mysql).toContain("create table `customer_auth_links`");
	});

	it("two plugins claiming the same table with different shapes are refused", () => {
		const other = defineSenlyPlugin({
			id: "other",
			schema: {
				tables: {
					otherLinks: defineTable("customer_auth_links", {
						id: column.uuid("id").primaryKey(),
						note: column.text("note").notNull(),
					}),
				},
			},
		});
		expect(() => compose([betterAuth, other])).toThrow(
			/conflicting_table_definition/,
		);
	});

	it("a plugin table colliding with a core table is refused by the compiler", () => {
		const impostor = defineSenlyPlugin({
			id: "impostor",
			schema: {
				tables: {
					customers: defineTable("customers", {
						id: column.uuid("id").primaryKey(),
						handle: column.string("handle", { length: 64 }).notNull(),
					}),
				},
			},
		});
		expect(() => compose([impostor])).toThrow(/conflicting_table_definition/);
	});

	it("the shipped better-auth bridge resolves its FK against core customers", () => {
		// Uses the REAL manifest table — not a fixture — so the deferred
		// `references((schema) => schema.customerSchema.id)` resolver is proven
		// against the actual composition path the server and CLI take.
		const plugin = defineSenlyPlugin({
			id: "better-auth",
			version: "1.0.0",
			schema: { tables: { customerAuthLinks: customerAuthLinksSchema } },
		});
		const ir = compose([plugin]);
		const links = ir.tables.find(
			(table) => table.name === "customer_auth_links",
		);
		expect(links!.foreignKeys[0]!.references).toEqual({
			table: "customers",
			columns: ["id"],
		});

		const sql = generateSQL({ dialect: "postgres", schema: ir }).sql.join("\n");
		expect(sql).toContain('foreign key ("customer_id") references "customers"');
		const mysql = generateSQL({ dialect: "mysql", schema: ir }).sql.join("\n");
		expect(mysql).toContain(
			"foreign key (`customer_id`) references `customers`",
		);
	});
});
