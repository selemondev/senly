/**
 * Check tenant-payment IR and SQL lowering without starting containers.
 *
 * The IR assertions cover runtime defaults, compound foreign keys, partial
 * unique predicates, and checks. SQL assertions cover physical types and the
 * different mechanisms that preserve one conditional-uniqueness rule.
 */
import { describe, expect, it } from "vitest";

import { generateSQL } from "@/engine/generators/sql";
import { buildTenantPayments } from "@/harness/conformance/tenant-payments";

const schema = buildTenantPayments();

const pg = generateSQL({ dialect: "postgres", schema }).sql.join("\n");
const mysql = generateSQL({ dialect: "mysql", schema }).sql.join("\n");

describe("tenant payments — IR (layer 1)", () => {
	it("runtime UUID defaults do not leak a database DEFAULT into the IR", () => {
		for (const table of schema.tables) {
			for (const column of Object.values(table.columns)) {
				if (column.name === "id") {
					expect(column.generated?.kind).toBe("uuidv7");
					expect(column.default).toBeUndefined();
				}
			}
		}
	});

	it("declares the merchant-scoped composite FK target (merchant_id, id)", () => {
		const attempts = schema.tables.find((t) => t.name === "payment_attempts");
		const fk = attempts?.foreignKeys.find(
			(k) => k.name === "payment_attempts_payment_fk",
		);
		expect(fk?.columns.map((c) => c.name)).toEqual([
			"merchant_id",
			"payment_intent_id",
		]);
		expect(fk?.references.table).toBe("payment_intents");
		expect(fk?.references.columns).toEqual(["merchant_id", "id"]);
	});

	it("declares the partial uniques with their predicates", () => {
		const attempts = schema.tables.find((t) => t.name === "payment_attempts");
		const activeNumber = attempts?.uniques.find(
			(k) => k.name === "payment_attempts_active_number_unique",
		);
		const activeProvider = attempts?.uniques.find(
			(k) => k.name === "payment_attempts_active_provider_unique",
		);
		expect(activeNumber?.columns.map((c) => c.name)).toEqual([
			"merchant_id",
			"payment_intent_id",
			"attempt_number",
		]);
		expect(activeNumber?.where?.kind).toBe("binary");
		expect(activeProvider?.columns.map((c) => c.name)).toEqual([
			"provider",
			"provider_reference",
		]);
		expect(activeProvider?.where?.kind).toBe("logical");
	});

	it("keeps runtime-generated UUIDs out of the DDL", () => {
		expect(pg).toMatch(/"id" uuid not null primary key/);
		expect(mysql).toMatch(
			"`id` varchar(36) character set ascii collate ascii_bin not null primary key",
		);
		// The id column itself must carry no DEFAULT; generation is adapter-owned.
		expect(pg).not.toMatch(/"id" uuid not null primary key.*default/i);
		expect(mysql).not.toMatch(
			/`id` varchar\(36\) character set ascii collate ascii_bin not null primary key.*default/i,
		);
		expect(mysql).not.toMatch(/auto_increment/);
	});
});

describe("tenant payments — SQL generation (layer 2)", () => {
	it("renders the physical types per dialect", () => {
		expect(pg).toMatch(/"merchant_id" bigint not null/);
		expect(pg).toMatch(/"provider" varchar\(64\)/);
		expect(mysql).toMatch(/`merchant_id` bigint not null/);
		expect(mysql).toMatch(/`provider` varchar\(64\)/);
	});

	it("lowers the partial unique to a WHERE on PostgreSQL, a generated column on MySQL", () => {
		expect(pg).toMatch(
			/create unique index "payment_attempts_active_number_unique" on "payment_attempts" \("merchant_id", "payment_intent_id", "attempt_number"\) where "deleted" = false/,
		);
		expect(mysql).toContain(
			"`senly_payment_attempts_active_number_unique` tinyint generated always as (case when `deleted` = false then 1 else null end) stored",
		);
	});

	it("renders the positive and success-requires-provider checks on both", () => {
		expect(pg).toContain(
			'constraint "payment_attempts_number_positive" check ("attempt_number" > 0)',
		);
		expect(pg).toContain(
			'constraint "payment_attempts_success_requires_provider" check (("status" != \'succeeded\') OR ("provider_reference" is not null))',
		);
		expect(mysql).toContain(
			"constraint `payment_attempts_number_positive` check (`attempt_number` > 0)",
		);
		expect(mysql).toContain(
			"constraint `payment_attempts_success_requires_provider` check ((`status` != 'succeeded') OR (`provider_reference` is not null))",
		);
	});
});
