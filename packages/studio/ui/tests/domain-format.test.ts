import { describe, expect, it } from "vitest";

import { shortId, statusTone } from "../src/lib/domain-format";

describe("shortId", () => {
	it("keeps the type prefix and collapses the uuid to its ends", () => {
		expect(shortId("pi_40090000-0000-4000-8000-000000895440")).toBe(
			"pi_4009…5440",
		);
	});

	it("shortens a bare uuid that has no `_` prefix", () => {
		expect(shortId("40090000-0000-4000-8000-000000895440")).toBe("4009…5440");
	});

	it("leaves an id too short to shorten unchanged", () => {
		// Nothing to collapse: the tail would swallow the head.
		expect(shortId("pi_abc")).toBe("pi_abc");
		expect(shortId("short")).toBe("short");
		expect(shortId("")).toBe("");
	});
});

describe("statusTone", () => {
	it("reads a finished checkout session as positive and a lapsed one as neutral", () => {
		expect(statusTone("COMPLETE")).toBe("positive");
		expect(statusTone("EXPIRED")).toBe("neutral");
	});
});
