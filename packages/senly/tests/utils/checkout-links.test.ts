import { describe, expect, it } from "vitest";

import {
	buildBenefitPortalPath,
	buildBenefitPortalUrl,
} from "@/core/utils/checkout-links";

describe("buildBenefitPortalUrl", () => {
	it("targets the site ORIGIN, not the API base path", () => {
		// baseUrl is the instance base (includes the API mount). The portal PAGE
		// lives at the origin, so the emitted link must drop `/api/billing`.
		const url = buildBenefitPortalUrl(
			"https://merchant.example.com/api/billing",
			"cus_1.deadbeef",
		);
		expect(url).toBe("https://merchant.example.com/benefits/cus_1.deadbeef");
		// Regression: must NOT carry the API path.
		expect(url).not.toContain("/api/billing");
	});

	it("works when the base URL is already an origin", () => {
		expect(buildBenefitPortalUrl("https://merchant.example.com", "tok")).toBe(
			"https://merchant.example.com/benefits/tok",
		);
	});

	it("preserves a non-default port", () => {
		expect(
			buildBenefitPortalUrl("http://localhost:3000/api/billing", "tok"),
		).toBe("http://localhost:3000/benefits/tok");
	});

	it("throws on an invalid base URL", () => {
		expect(() => buildBenefitPortalUrl("not-a-url", "tok")).toThrow();
	});

	it("buildBenefitPortalPath is the origin-relative page path", () => {
		expect(buildBenefitPortalPath("tok")).toBe("/benefits/tok");
	});
});
