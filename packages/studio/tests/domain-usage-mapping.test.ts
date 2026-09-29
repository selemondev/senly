/**
 * The usage lane's own decisions, pure: the shapes it maps, the reads each
 * surface makes, and which lane code each SDK refusal becomes.
 */
import { describe, expect, it } from "vitest";

import { toMeterSummary } from "../src/lanes/domain/read";
import type { SdkMeter } from "../src/lanes/domain/read";

const CREATED = 1_700_000_000;
const METER: SdkMeter = {
	id: "mtr_0199a0a0-0000-7000-8000-000000000040",
	name: "API calls",
	slug: "api-calls",
	event_name: "api.call",
	filter: null,
	aggregation: "SUM",
	aggregation_property: "quantity",
	active: true,
	created_at: CREATED,
	updated_at: CREATED + 60,
};

describe("toMeterSummary", () => {
	it("carries the property and status and turns seconds into ISO strings", () => {
		expect(toMeterSummary(METER)).toEqual({
			id: METER.id,
			name: "API calls",
			slug: "api-calls",
			eventName: "api.call",
			aggregation: "SUM",
			aggregationProperty: "quantity",
			active: true,
			createdAt: "2023-11-14T22:13:20.000Z",
		});
	});
});
