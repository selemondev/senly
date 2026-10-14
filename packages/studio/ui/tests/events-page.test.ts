import { describe, expect, it } from "vitest";

import { deliveryAttemptsSummary } from "../src/routes/events/format";
import {
	eventQueryFromSearch,
	eventsSearchSchema,
	initialEventsSearch,
	objectRoute,
} from "../src/routes/events/search";

const CURSOR = "evt_40090000-0000-4000-8000-000000895440";
const INTENT = "pi_40010000-000d-4000-8000-0000000f424d";

describe("eventQueryFromSearch", () => {
	it("forwards the page size and the cursor of the page on screen", () => {
		expect(
			eventQueryFromSearch({
				limit: 50,
				page: 2,
				starting_after: CURSOR,
			}),
		).toMatchObject({ limit: 50, startingAfter: CURSOR });
	});

	it("forwards the type and object filters when set", () => {
		expect(
			eventQueryFromSearch({
				...initialEventsSearch,
				type: "payment_intent.succeeded",
				objectType: "payment_intent",
				objectId: INTENT,
			}),
		).toMatchObject({
			type: "payment_intent.succeeded",
			objectType: "payment_intent",
			objectId: INTENT,
		});
	});

	it("drops a blank type rather than sending an empty filter", () => {
		const query = eventQueryFromSearch({
			...initialEventsSearch,
			type: "   ",
		});
		expect(query.type).toBeUndefined();
	});
});

describe("eventsSearchSchema", () => {
	it("keeps the cursor, page and filters a shared link carries", () => {
		expect(
			eventsSearchSchema.parse({
				limit: "50",
				type: "payment_intent.succeeded",
				objectType: "payment_intent",
				objectId: INTENT,
				ending_before: CURSOR,
				page: "3",
			}),
		).toEqual({
			limit: 50,
			type: "payment_intent.succeeded",
			objectType: "payment_intent",
			objectId: INTENT,
			ending_before: CURSOR,
			page: 3,
		});
	});

	it("heals a hand-edited url instead of throwing the reader at an error", () => {
		expect(
			eventsSearchSchema.parse({
				limit: "abc",
				page: "x",
			}),
		).toEqual({ limit: 50 });
	});
});

describe("objectRoute", () => {
	it("re-prefixes a stored object id and routes it to its page", () => {
		expect(
			objectRoute("customer", "40010000-0004-4000-8000-0000000f4244"),
		).toEqual({
			to: "/customers/$id",
			id: "cus_40010000-0004-4000-8000-0000000f4244",
			objectType: "customer",
		});
		expect(
			objectRoute("payment_intent", "40050000-0001-4000-8000-000004c4b401")?.to,
		).toBe("/payment-intents/$id");
		expect(
			objectRoute("webhook_endpoint", "40090000-0001-4000-8000-000008954401")
				?.to,
		).toBe("/webhooks/$id");
		expect(
			objectRoute("benefit", "40120000-0001-4000-8000-000000000001")?.to,
		).toBe("/benefits/$id");
		expect(
			objectRoute("benefit_grant", "40130000-0001-4000-8000-000000000001")?.to,
		).toBe("/benefit-grants/$id");
	});
	it("routes nothing it cannot name or validate", () => {
		expect(
			objectRoute("ledger_entry", "40010000-0004-4000-8000-0000000f4244"),
		).toBeNull();
		expect(objectRoute("customer", "not-a-uuid")).toBeNull();
		expect(objectRoute(null, null)).toBeNull();
	});
});

describe("deliveryAttemptsSummary", () => {
	it("counts attempts, not delivery rows", () => {
		expect(
			deliveryAttemptsSummary({
				deliveryCount: 5,
				successfulDeliveries: 0,
				failedDeliveries: 5,
			}),
		).toBe("5 attempts · 0 succeeded · 5 failed");
	});
	it("says one attempt in the singular", () => {
		expect(
			deliveryAttemptsSummary({
				deliveryCount: 1,
				successfulDeliveries: 1,
				failedDeliveries: 0,
			}),
		).toBe("1 attempt · 1 succeeded · 0 failed");
	});
	it("has nothing to say before the first attempt", () => {
		expect(
			deliveryAttemptsSummary({
				deliveryCount: 0,
				successfulDeliveries: 0,
				failedDeliveries: 0,
			}),
		).toBeNull();
	});
});
