import { describe, expect, it } from "vitest";

import { DOMAIN_LIST_LIMIT_DEFAULT } from "../../src/lanes/domain/contract";
import {
	deliveriesQueryFromSearch,
	deliveryQueryFromEndpointSearch,
	endpointDeliveriesSearchSchema,
	hostOf,
	initialWebhooksSearch,
	listeningLabel,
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
				page: 2,
				starting_after: CURSOR,
				view: "endpoints",
			}),
		).toMatchObject({ limit: 50, startingAfter: CURSOR });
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
	it("keeps the cursor, page and active filter a shared link carries", () => {
		expect(
			webhooksSearchSchema.parse({
				limit: "50",
				active: "true",
				ending_before: CURSOR,
				page: "3",
			}),
		).toEqual({
			limit: 50,
			active: true,
			ending_before: CURSOR,
			page: 3,
			view: "endpoints",
		});
	});

	it("heals a hand-edited url instead of throwing the reader at an error", () => {
		expect(
			webhooksSearchSchema.parse({
				limit: "abc",
				active: "weird",
				page: "x",
			}),
		).toEqual({ limit: DOMAIN_LIST_LIMIT_DEFAULT, view: "endpoints" });
	});
});

describe("webhooksSearchSchema views", () => {
	it("heals the retired queue view to deliveries and unknown values to endpoints", () => {
		expect(webhooksSearchSchema.parse({ view: "queue" }).view).toBe(
			"deliveries",
		);
		expect(webhooksSearchSchema.parse({ view: "nope" }).view).toBe("endpoints");
	});
	it("drops a status or endpoint it cannot read", () => {
		const search = webhooksSearchSchema.parse({
			view: "deliveries",
			status: "LOST",
			endpoint: "x",
		});
		expect(search.status).toBeUndefined();
		expect(search.endpoint).toBeUndefined();
	});
});

describe("deliveriesQueryFromSearch", () => {
	const now = new Date("2026-10-01T12:34:56.789Z");
	it("windows the last 24 hours from the start of the current minute", () => {
		const query = deliveriesQueryFromSearch(
			webhooksSearchSchema.parse({
				view: "deliveries",
				window: "24h",
				status: "RETRYING",
			}),
			now,
		);
		expect(query.createdAfter).toBe("2026-09-30T12:34:00.000Z");
		expect(query.status).toBe("RETRYING");
	});
	it("sends no window by default", () => {
		expect(
			deliveriesQueryFromSearch(
				webhooksSearchSchema.parse({ view: "deliveries" }),
				now,
			).createdAfter,
		).toBeUndefined();
	});
});

describe("listeningLabel", () => {
	it("reads an empty list as no events, since dispatch matches nothing against it", () => {
		expect(listeningLabel(0)).toBe("No events");
		expect(listeningLabel(1)).toBe("1 event");
		expect(listeningLabel(3)).toBe("3 events");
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

describe("deliveryQueryFromEndpointSearch", () => {
	const ENDPOINT = "we_40060000-0000-4000-8000-0000000493e0";

	it("steps older past the last row and newer before the first", () => {
		expect(
			deliveryQueryFromEndpointSearch(ENDPOINT, {
				deliveriesCursor: DELIVERY,
				deliveriesDirection: "older",
			}),
		).toEqual({ endpointId: ENDPOINT, limit: 25, startingAfter: DELIVERY });
		expect(
			deliveryQueryFromEndpointSearch(ENDPOINT, {
				deliveriesCursor: DELIVERY,
				deliveriesDirection: "newer",
			}),
		).toEqual({ endpointId: ENDPOINT, limit: 25, endingBefore: DELIVERY });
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
