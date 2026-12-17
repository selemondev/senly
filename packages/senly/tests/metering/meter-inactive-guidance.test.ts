import { guidanceForErrorCode } from "@senly/errors";
import { describe, expect, it } from "vitest";

describe("METER_INACTIVE guidance", () => {
	const guidance = guidanceForErrorCode("METER_INACTIVE");

	it("names the meter to reactivate and gives a complete agent block", () => {
		expect(guidance?.action).toMatch(/^[A-Z].*\.$/);
		expect(guidance?.action).toContain("context.meter_id");
		expect(guidance?.agent).toMatchObject({
			retry: "none",
			needs_customer: false,
			instruction: expect.stringMatching(/^[A-Z].*\.$/),
		});
		expect(guidance?.agent).not.toHaveProperty("wait_seconds");
	});
});
