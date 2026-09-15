import { describe, expect, it } from "vitest";

import {
	endpointDeliveriesSearchSchema,
	hostOf,
	initialWebhooksSearch,
	webhookEndpointQueryFromSearch,
	webhooksSearchSchema,
} from "../src/routes/webhooks/search";

const CURSOR = "we_40060000-0000-4000-8000-0000000493e0";
const DELIVERY = "whd_40070000-0000-4000-8000-00000004c4b4";

describe("webhookEndpointQueryFromSearch", () => {
	it("forwards the page size and the cursor of the page on screen", () => {
		expect(
			webhookEndpointQueryFromSearch({
				limit: 50,
				trail: [CURSOR],
				ending_before: CURSOR,
			}),
		).toMatchObject({ limit: 50, endingBefore: CURSOR });
	});

	it("forwards the active filter for both toggle states", () => {
		expect(
			webhookEndpointQueryFromSearch({
				...initialWebhooksSearch,
				active: true,
			}),
		).toMatchObject({ active: true });
		expect(
			webhookEndpointQueryFromSearch({
				...initialWebhooksSearch,
				active: false,
			}),
		).toMatchObject({ active: false });
	});

	it("omits the active filter when it is absent", () => {
		expect(
			webhookEndpointQueryFromSearch(initialWebhooksSearch).active,
		).toBeUndefined();
	});
});

describe("webhooksSearchSchema", () => {
	it("keeps the cursor, trail and active filter a shared link carries", () => {
		expect(
			webhooksSearchSchema.parse({
				limit: "50",
				active: "true",
				ending_before: CURSOR,
				trail: CURSOR,
			}),
		).toEqual({
			limit: 50,
			active: true,
			ending_before: CURSOR,
			trail: [CURSOR],
		});
	});

	it("heals a hand-edited url instead of throwing the reader at an error", () => {
		expect(
			webhooksSearchSchema.parse({
				limit: "abc",
				active: "weird",
				trail: 7,
			}),
		).toEqual({ limit: 25, trail: [] });
	});
});

describe("endpointDeliveriesSearchSchema", () => {
	it("keeps a real delivery cursor and its direction", () => {
		expect(
			endpointDeliveriesSearchSchema.parse({
				deliveriesCursor: DELIVERY,
				deliveriesDirection: "older",
			}),
		).toEqual({ deliveriesCursor: DELIVERY, deliveriesDirection: "older" });
	});

	it("drops a cursor that is not a delivery id", () => {
		expect(
			endpointDeliveriesSearchSchema.parse({ deliveriesCursor: "whd_bogus" })
				.deliveriesCursor,
		).toBeUndefined();
	});
});

describe("hostOf", () => {
	it("keeps the host and path a reader scans, dropping the scheme", () => {
		expect(hostOf("https://hooks.example.com/senly/events")).toBe(
			"hooks.example.com/senly/events",
		);
	});

	it("shows an unparseable url verbatim rather than dropping it", () => {
		expect(hostOf("not a url")).toBe("not a url");
	});
});
