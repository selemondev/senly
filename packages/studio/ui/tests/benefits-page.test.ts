import { describe, expect, it } from "vitest";

import { benefitTypeSchema } from "../../src/lanes/domain/contract";
import {
	benefitGrantQueryFromSearch,
	benefitGrantsSearchSchema,
	initialBenefitGrantsSearch,
} from "../src/routes/benefit-grants/search";
import { benefitPickerLabel } from "../src/routes/benefits/benefit-picker";
import {
	benefitQueryFromSearch,
	benefitsSearchSchema,
	initialBenefitsSearch,
} from "../src/routes/benefits/search";
import {
	BENEFIT_DELIVERY_LABELS,
	BENEFIT_DELIVERY_TONES,
	BENEFIT_GRANT_STATUS_LABELS,
	BENEFIT_GRANT_STATUS_TONES,
	BENEFIT_STATE_LABELS,
	BENEFIT_STATE_TONES,
	benefitTypeLabel,
} from "../src/routes/benefits/state";

const BENEFIT = "ben_40080000-0000-4000-8000-000000000001";
const BENEFIT_BEFORE = "ben_40080000-0000-4000-8000-000000000002";
const GRANT = "bgr_40090000-0000-4000-8000-000000000001";
const GRANT_BEFORE = "bgr_40090000-0000-4000-8000-000000000002";
const CUSTOMER = "cus_40010000-0000-4000-8000-000000000004";

describe("benefitQueryFromSearch", () => {
	it("sends no filter, cursor or search on the first unfiltered page", () => {
		expect(benefitQueryFromSearch(initialBenefitsSearch)).toEqual({
			limit: 50,
		});
	});

	it("forwards the cursor, type, state and trimmed term when set", () => {
		expect(
			benefitQueryFromSearch({
				limit: 25,
				page: 2,
				ending_before: BENEFIT_BEFORE,
				type: ["CREDITS"],
				state: ["deleted"],
				q: "  pro-seats ",
			}),
		).toEqual({
			limit: 25,
			endingBefore: BENEFIT_BEFORE,
			type: ["CREDITS"],
			state: ["deleted"],
			search: "pro-seats",
		});
	});
});

describe("benefitsSearchSchema", () => {
	it("keeps the cursor, page, filters and term a shared link carries", () => {
		expect(
			benefitsSearchSchema.parse({
				limit: "100",
				starting_after: BENEFIT,
				page: "3",
				type: "LICENSE_KEYS",
				state: "inactive",
				q: " seats ",
			}),
		).toEqual({
			limit: 100,
			starting_after: BENEFIT,
			page: 3,
			type: ["LICENSE_KEYS"],
			state: ["inactive"],
			q: "seats",
		});
	});

	it("heals a hand-edited url instead of throwing the reader at an error", () => {
		expect(
			benefitsSearchSchema.parse({
				limit: "7",
				starting_after: GRANT,
				type: "discord_role",
				state: "archived",
				q: "   ",
				page: "x",
			}),
		).toEqual({ limit: 50 });
	});

	it("keeps only starting_after when a url carries both cursors", () => {
		const search = benefitsSearchSchema.parse({
			starting_after: BENEFIT,
			ending_before: BENEFIT_BEFORE,
		});
		expect(search.starting_after).toBe(BENEFIT);
		expect(search.ending_before).toBeUndefined();
	});

	it("drops a term longer than the lane accepts", () => {
		expect(benefitsSearchSchema.parse({ q: "s".repeat(101) })).toEqual({
			limit: 50,
		});
	});
});

describe("benefitGrantQueryFromSearch", () => {
	it("sends no filter or cursor on the first unfiltered page", () => {
		expect(benefitGrantQueryFromSearch(initialBenefitGrantsSearch)).toEqual({
			limit: 50,
		});
	});

	it("forwards the cursor, status, delivery, benefit and customer when set", () => {
		expect(
			benefitGrantQueryFromSearch({
				limit: 50,
				page: 2,
				starting_after: GRANT,
				status: ["FAILED"],
				fulfillment: ["PENDING"],
				benefit: BENEFIT,
				customer: CUSTOMER,
			}),
		).toEqual({
			limit: 50,
			startingAfter: GRANT,
			status: ["FAILED"],
			fulfillment: ["PENDING"],
			benefit: BENEFIT,
			customer: CUSTOMER,
		});
	});
});

describe("benefitGrantsSearchSchema", () => {
	it("keeps the filters a View all link carries", () => {
		expect(
			benefitGrantsSearchSchema.parse({
				benefit: BENEFIT,
				customer: CUSTOMER,
				status: "REVOKED",
				fulfillment: "DELIVERED",
			}),
		).toEqual({
			limit: 50,
			benefit: BENEFIT,
			customer: CUSTOMER,
			status: ["REVOKED"],
			fulfillment: ["DELIVERED"],
		});
	});

	it("heals a hand-edited url instead of throwing the reader at an error", () => {
		expect(
			benefitGrantsSearchSchema.parse({
				limit: "abc",
				starting_after: BENEFIT,
				status: "granted",
				fulfillment: "SENT",
				benefit: "ben_nope",
				customer: GRANT,
			}),
		).toEqual({ limit: 50 });
	});

	it("keeps only starting_after when a url carries both cursors", () => {
		const search = benefitGrantsSearchSchema.parse({
			starting_after: GRANT,
			ending_before: GRANT_BEFORE,
		});
		expect(search.starting_after).toBe(GRANT);
		expect(search.ending_before).toBeUndefined();
	});
});

describe("benefit display", () => {
	it("shows active benefits green and inactive or deleted ones neutral", () => {
		expect(BENEFIT_STATE_LABELS).toEqual({
			active: "Active",
			inactive: "Inactive",
			deleted: "Deleted",
		});
		expect(BENEFIT_STATE_TONES).toEqual({
			active: "positive",
			inactive: "neutral",
			deleted: "neutral",
		});
	});

	it("colours grants by status: granted green, pending blue, failed red, revoked neutral", () => {
		expect(BENEFIT_GRANT_STATUS_LABELS).toEqual({
			GRANTED: "Granted",
			PENDING: "Pending",
			FAILED: "Failed",
			REVOKED: "Revoked",
		});
		expect(BENEFIT_GRANT_STATUS_TONES).toEqual({
			GRANTED: "positive",
			PENDING: "info",
			FAILED: "negative",
			REVOKED: "neutral",
		});
	});

	it("colours deliveries: delivered green, pending blue, failed red, removal needed amber", () => {
		expect(BENEFIT_DELIVERY_LABELS).toEqual({
			DELIVERED: "Delivered",
			PENDING: "Pending",
			FAILED: "Failed",
			REVOCATION_REQUIRED: "Removal needed",
		});
		expect(BENEFIT_DELIVERY_TONES).toEqual({
			DELIVERED: "positive",
			PENDING: "info",
			FAILED: "negative",
			REVOCATION_REQUIRED: "warning",
		});
	});

	it("names every benefit type in sentence case", () => {
		expect(benefitTypeSchema.options.map(benefitTypeLabel)).toEqual([
			"Custom",
			"Credits",
			"License keys",
			"Feature flag",
			"File downloads",
			"Discord role",
			"GitHub repository",
			"Slack Connect",
			"Limit",
		]);
	});
});

describe("benefitPickerLabel", () => {
	it("prefers a known name, then the looked-up one", () => {
		expect(benefitPickerLabel(BENEFIT, "Pro seats", null)).toBe("Pro seats");
		expect(
			benefitPickerLabel(BENEFIT, undefined, {
				name: "Credits pack",
				pending: false,
			}),
		).toBe("Credits pack");
	});

	it("stays blank while the lookup runs and falls back to the id when nothing is found", () => {
		expect(
			benefitPickerLabel(BENEFIT, undefined, {
				name: undefined,
				pending: true,
			}),
		).toBe("");
		expect(
			benefitPickerLabel(BENEFIT, undefined, {
				name: undefined,
				pending: false,
			}),
		).toBe(BENEFIT);
	});
});
