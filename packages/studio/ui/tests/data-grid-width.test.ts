import { describe, expect, it } from "vitest";

import { middleEllipsis } from "../src/components/cell-text";
import { initialColumnWidth } from "../src/components/data-grid-width";

describe("initialColumnWidth", () => {
	it("gives fixed-shape types their own width, but never less than the name needs", () => {
		expect(initialColumnWidth({ header: "id", dataType: "uuid" }, [])).toBe(
			120,
		);
		expect(
			initialColumnWidth({ header: "payment_method_id", dataType: "uuid" }, []),
		).toBe(159);
		expect(
			initialColumnWidth({ header: "deleted", dataType: "boolean" }, []),
		).toBe(89);
		expect(
			initialColumnWidth(
				{ header: "created_at", dataType: "timestamp with time zone" },
				[],
			),
		).toBe(168);
		expect(
			initialColumnWidth({ header: "metadata", dataType: "jsonb" }, []),
		).toBe(240);
	});

	it("sizes text to its 90th-percentile value, clamped to 64–360", () => {
		expect(
			initialColumnWidth(
				{ header: "first_name", dataType: "character varying" },
				["Amina", "Achieng"],
			),
		).toBe(110);
		expect(
			initialColumnWidth({ header: "email", dataType: "character varying" }, [
				"amina.achieng@example.com",
			]),
		).toBe(204);
		expect(
			initialColumnWidth({ header: "notes", dataType: "text" }, [
				"x".repeat(200),
			]),
		).toBe(360);
		expect(initialColumnWidth({ header: "n", dataType: null }, ["1"])).toBe(64);
	});

	it("sizes an array of a fixed-shape type from its values, not the element's shape", () => {
		expect(
			initialColumnWidth({ header: "tags", dataType: "uuid[]" }, ['["a","b"]']),
		).toBe(89);
		expect(
			initialColumnWidth({ header: "tags", dataType: "_uuid" }, ['["a","b"]']),
		).toBe(89);
		expect(
			initialColumnWidth({ header: "seen", dataType: "timestamptz[]" }, [
				'["a","b"]',
			]),
		).toBe(89);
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
