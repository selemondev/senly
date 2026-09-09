import { describe, expect, it } from "vitest";

import {
	assessPerimeterExposure,
	PERIMETER_WARNING,
} from "@/core/init/perimeter";

describe("assessPerimeterExposure (F1)", () => {
	it("warns in production when no trusted origins are configured", () => {
		const result = assessPerimeterExposure([], true);
		expect(result.warn).toBe(true);
		expect(result.message).toBe(PERIMETER_WARNING);
	});

	it("does not warn in production when trusted origins are configured", () => {
		expect(assessPerimeterExposure(["https://app.example.com"], true)).toEqual({
			warn: false,
		});
	});

	it("does not warn in development even with no trusted origins", () => {
		expect(assessPerimeterExposure([], false)).toEqual({ warn: false });
	});

	it("does not warn in development with trusted origins", () => {
		expect(assessPerimeterExposure(["https://app.example.com"], false)).toEqual(
			{ warn: false },
		);
	});
});
