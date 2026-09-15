import { describe, expect, it } from "vitest";

import {
	eventQueryFromSearch,
	eventsSearchSchema,
	initialEventsSearch,
	objectRefHref,
} from "../src/routes/events/search";

const CURSOR = "evt_40090000-0000-4000-8000-000000895440";
const INTENT = "pi_40010000-000d-4000-8000-0000000f424d";

describe("eventQueryFromSearch", () => {
	it("forwards the page size and the cursor of the page on screen", () => {
		expect(
			eventQueryFromSearch({
				limit: 50,
				trail: [CURSOR],
				ending_before: CURSOR,
			}),
		).toMatchObject({ limit: 50, endingBefore: CURSOR });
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
	it("keeps the cursor, trail and filters a shared link carries", () => {
		expect(
			eventsSearchSchema.parse({
				limit: "50",
				type: "payment_intent.succeeded",
				objectType: "payment_intent",
				objectId: INTENT,
				ending_before: CURSOR,
				trail: CURSOR,
			}),
		).toEqual({
			limit: 50,
			type: "payment_intent.succeeded",
			objectType: "payment_intent",
			objectId: INTENT,
			ending_before: CURSOR,
			trail: [CURSOR],
		});
	});

	it("heals a hand-edited url instead of throwing the reader at an error", () => {
		expect(
			eventsSearchSchema.parse({
				limit: "abc",
				trail: 7,
			}),
		).toEqual({ limit: 25, trail: [] });
	});
});

describe("objectRefHref", () => {
	it("links a payment_intent ref to its Layer A page", () => {
		expect(objectRefHref("payment_intent", INTENT)).toBe(
			`/payment-intents/${INTENT}`,
		);
	});

	it("does not link an object type without a page in this phase", () => {
		expect(objectRefHref("invoice", "in_40010000")).toBeNull();
	});

	it("does not link a malformed payment_intent ref", () => {
		expect(objectRefHref("payment_intent", "weird_40010000")).toBeNull();
		expect(objectRefHref("payment_intent", null)).toBeNull();
	});
});
