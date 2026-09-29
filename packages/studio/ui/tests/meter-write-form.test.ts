import { describe, expect, it } from "vitest";

import { distinctEventNames } from "../src/components/meter-picker";
import {
	emptyMeterForm,
	meterCreateDirty,
	slugFromName,
	validateMeterCreate,
	validateMeterRename,
	withMeterName,
	withMeterSlug,
} from "../src/routes/meters/write-form";
import type { MeterFormValues } from "../src/routes/meters/write-form";

const filled = (patch: Partial<MeterFormValues> = {}): MeterFormValues => ({
	...withMeterName(emptyMeterForm(), " API calls "),
	eventName: " api.call ",
	...patch,
});

describe("slugFromName", () => {
	it("derives a slug the SDK accepts", () => {
		expect(slugFromName("API calls")).toBe("api-calls");
		expect(slugFromName("  Café — Orders!! ")).toBe("cafe-orders");
		expect(slugFromName("GPU_seconds v2")).toBe("gpu-seconds-v2");
		expect(slugFromName("—")).toBe("");
	});

	it("stays within 255 characters without a trailing dash", () => {
		expect(slugFromName(`${"a".repeat(254)} b`)).toBe("a".repeat(254));
	});
});

describe("the slug box", () => {
	it("follows the name until the reader types a slug, and again once they clear it", () => {
		const named = withMeterName(emptyMeterForm(), "API calls");
		expect(named.slug).toBe("api-calls");
		const typed = withMeterSlug(named, "calls");
		expect(withMeterName(typed, "API requests").slug).toBe("calls");
		const cleared = withMeterSlug(typed, "");
		expect(withMeterName(cleared, "API requests").slug).toBe("api-requests");
	});
});

describe("validateMeterCreate", () => {
	it("sends no property for a count, even one typed before switching to Count", () => {
		expect(
			validateMeterCreate(
				filled({ aggregation: "COUNT", aggregationProperty: "quantity" }),
			),
		).toEqual({
			state: "ready",
			input: {
				name: "API calls",
				slug: "api-calls",
				eventName: "api.call",
				aggregation: "COUNT",
			},
		});
	});

	it("requires the property for every other aggregation, and sends it trimmed", () => {
		expect(
			validateMeterCreate(
				filled({ aggregation: "SUM", aggregationProperty: " " }),
			),
		).toEqual({
			state: "invalid",
			errors: {
				aggregationProperty:
					"Enter the event property to aggregate, like quantity",
			},
		});
		expect(
			validateMeterCreate(
				filled({
					aggregation: "LAST_DURING_PERIOD",
					aggregationProperty: " seats ",
				}),
			),
		).toMatchObject({
			state: "ready",
			input: {
				aggregation: "LAST_DURING_PERIOD",
				aggregationProperty: "seats",
			},
		});
	});

	it("names every box the SDK would refuse", () => {
		expect(
			validateMeterCreate({
				...emptyMeterForm(),
				name: "x".repeat(256),
				slug: "API calls",
				slugEdited: true,
				aggregation: "MAX",
			}),
		).toEqual({
			state: "invalid",
			errors: {
				name: "Shorten the name to 255 characters or fewer",
				slug: "Use lowercase letters and digits joined by single - or _, like api-calls",
				eventName: "Enter the event name your app reports, like api.call",
				aggregationProperty:
					"Enter the event property to aggregate, like quantity",
			},
		});
		expect(
			validateMeterCreate(filled({ name: " ", slug: "", slugEdited: false })),
		).toEqual({
			state: "invalid",
			errors: { name: "Enter a name", slug: "Enter a slug" },
		});
	});
});

describe("validateMeterRename", () => {
	it("sends the trimmed name only when it changed", () => {
		expect(validateMeterRename("API calls", " API requests ")).toEqual({
			state: "ready",
			input: { name: "API requests" },
		});
		expect(validateMeterRename("API calls", " API calls ")).toEqual({
			state: "unchanged",
		});
	});

	it("refuses an empty or over-long name", () => {
		expect(validateMeterRename("API calls", "  ")).toEqual({
			state: "invalid",
			error: "Enter a name",
		});
		expect(validateMeterRename("API calls", "x".repeat(256))).toEqual({
			state: "invalid",
			error: "Shorten the name to 255 characters or fewer",
		});
	});
});

describe("meterCreateDirty", () => {
	it("is clean untouched or with stray whitespace, dirty once a name is typed", () => {
		expect(meterCreateDirty(emptyMeterForm())).toBe(false);
		expect(meterCreateDirty({ ...emptyMeterForm(), eventName: "  " })).toBe(
			false,
		);
		expect(meterCreateDirty(withMeterName(emptyMeterForm(), "A"))).toBe(true);
	});
});

describe("distinctEventNames", () => {
	it("offers each event name once, in order, keeping one the url already holds", () => {
		expect(
			distinctEventNames(
				[
					{ eventName: "gpu.second" },
					{ eventName: "api.call" },
					{ eventName: "api.call" },
				],
				"legacy.call",
			),
		).toEqual(["api.call", "gpu.second", "legacy.call"]);
	});
});
