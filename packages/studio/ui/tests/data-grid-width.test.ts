import { describe, expect, it } from "vitest";

import { middleEllipsis } from "../src/components/cell-text";
import {
	headerTypeFits,
	initialColumnWidth,
} from "../src/components/data-grid-width";

describe("initialColumnWidth", () => {
	it("gives fixed-shape types their own width, but never less than the name needs", () => {
		expect(initialColumnWidth({ header: "id", dataType: "uuid" }, [])).toBe(
			96,
		);
		expect(
			initialColumnWidth({ header: "payment_method_id", dataType: "uuid" }, []),
		).toBe(169);
		expect(
			initialColumnWidth({ header: "deleted", dataType: "boolean" }, []),
		).toBe(97);
		expect(
			initialColumnWidth(
				{ header: "created_at", dataType: "timestamp with time zone" },
				[],
			),
		).toBe(183);
		expect(
			initialColumnWidth({ header: "metadata", dataType: "jsonb" }, []),
		).toBe(104);
	});

	it("makes room for the key badges beside the name", () => {
		expect(
			initialColumnWidth(
				{ header: "id", dataType: "uuid", isPrimaryKey: true },
				[],
			),
		).toBe(101);
		expect(
			initialColumnWidth(
				{
					header: "price_id",
					dataType: "text",
					foreignKey: { table: "prices", column: "id" },
				},
				[],
			),
		).toBe(140);
	});

	it("sizes text to its 90th-percentile value, capped so one long value costs no columns", () => {
		expect(
			initialColumnWidth(
				{ header: "first_name", dataType: "character varying" },
				["Amina", "Achieng"],
			),
		).toBe(118);
		expect(
			initialColumnWidth({ header: "phone", dataType: "character varying" }, [
				"+254710000000",
			]),
		).toBe(127);
		expect(
			initialColumnWidth({ header: "email", dataType: "character varying" }, [
				"amina.achieng@example.com",
			]),
		).toBe(136);
		expect(
			initialColumnWidth({ header: "notes", dataType: "text" }, [
				"x".repeat(200),
			]),
		).toBe(136);
		expect(initialColumnWidth({ header: "n", dataType: null }, ["1"])).toBe(64);
	});

	it("sizes an array of a fixed-shape type from its values, not the element's shape", () => {
		expect(
			initialColumnWidth({ header: "tags", dataType: "uuid[]" }, ['["a","b"]']),
		).toBe(96);
		expect(
			initialColumnWidth({ header: "tags", dataType: "_bool" }, ['["a","b"]']),
		).toBe(96);
		expect(
			initialColumnWidth({ header: "seen", dataType: "timestamptz[]" }, [
				'["a","b"]',
			]),
		).toBe(96);
	});
});

describe("headerTypeFits", () => {
	it("shows the type only where at least two characters of it fit", () => {
		const id = { header: "id", isPrimaryKey: true };
		expect(headerTypeFits(id, 101)).toBe(false);
		expect(headerTypeFits(id, 128)).toBe(false);
		expect(headerTypeFits(id, 129)).toBe(true);
	});
});

describe("middleEllipsis", () => {
	it("keeps a uuid's head and tail, where seeded ids differ", () => {
		expect(middleEllipsis("40010000-0000-4000-8000-0000000f4267")).toBe(
			"4001…4267",
		);
		expect(middleEllipsis("short")).toBe("short");
	});
});
