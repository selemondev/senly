import { describe, expect, it } from "vitest";

import type { DeliverySummary } from "../../src/lanes/domain/contract";
import { cutToWindow, responseCodeTone } from "../src/routes/webhooks/queue";
import {
	deliveryQueryFromEndpointSearch,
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
		).toEqual({ limit: 25, view: "endpoints" });
	});

	it("keeps a real view and heals an unknown one to the endpoints tab", () => {
		expect(webhooksSearchSchema.parse({ view: "queue" }).view).toBe("queue");
		expect(webhooksSearchSchema.parse({ view: "bogus" }).view).toBe(
			"endpoints",
		);
		expect(webhooksSearchSchema.parse({}).view).toBe("endpoints");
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

/** A delivery summary with only its window-relevant fields varied. */
const delivery = (createdAt: string): DeliverySummary => ({
	id: DELIVERY,
	endpointId: "we_40060000-0000-4000-8000-0000000493e0",
	eventId: "evt_40050000-0000-4000-8000-000000030d40",
	eventType: null,
	url: "https://example.test/webhooks",
	status: "SUCCEEDED",
	attempts: 1,
	statusCode: 200,
	responseTimeMs: 24,
	deliveredAt: null,
	nextRetryAt: null,
	trigger: "SYSTEM",
	createdAt,
});

describe("cutToWindow", () => {
	const NOW = Date.parse("2026-09-15T12:00:00.000Z");
	const DAY = 24 * 60 * 60 * 1000;

	it("keeps rows inside the window and drops older ones", () => {
		const fresh = delivery(new Date(NOW - 60_000).toISOString());
		const edge = delivery(new Date(NOW - DAY + 1_000).toISOString());
		const stale = delivery(new Date(NOW - DAY - 1_000).toISOString());
		const cut = cutToWindow([fresh, edge, stale], NOW, DAY);
		expect(cut.rows).toEqual([fresh, edge]);
		expect(cut.capped).toBe(false);
	});

	it("caps only when a full page is entirely in the window", () => {
		const iso = new Date(NOW - 60_000).toISOString();
		const full = Array.from({ length: 100 }, () => delivery(iso));
		expect(cutToWindow(full, NOW, DAY).capped).toBe(true);

		const partial = full.slice();
		partial[0] = delivery(new Date(NOW - DAY - 1_000).toISOString());
		const cut = cutToWindow(partial, NOW, DAY);
		expect(cut.rows).toHaveLength(99);
		expect(cut.capped).toBe(false);
	});

	it("does not cap a page shorter than the fetch limit", () => {
		const iso = new Date(NOW - 60_000).toISOString();
		const short = Array.from({ length: 10 }, () => delivery(iso));
		expect(cutToWindow(short, NOW, DAY).capped).toBe(false);
	});
});

describe("responseCodeTone", () => {
	it("colours a delivery by its last response code", () => {
		expect(responseCodeTone(200)).toBe("positive");
		expect(responseCodeTone(404)).toBe("negative");
		expect(responseCodeTone(500)).toBe("negative");
		expect(responseCodeTone(null)).toBe("neutral");
	});
});
