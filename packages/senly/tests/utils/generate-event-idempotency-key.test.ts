import { EventsEnum } from "@senly/shared";
import { describe, expect, it } from "vitest";

import {
	generateEventIdempotencyKey,
	subscriptionEndedEventIdempotencyKey,
} from "@/core/api/utils/generate-event-idempotency-key";

describe("generateEventIdempotencyKey", () => {
	it.each([
		EventsEnum.PAYMENT_METHOD_ATTACHED,
		EventsEnum.PAYMENT_METHOD_DETACHED,
	])("gives each %s of the same payment method its own key", (eventType) => {
		const first = generateEventIdempotencyKey(eventType, "pm_123");
		const second = generateEventIdempotencyKey(eventType, "pm_123");

		expect(first).not.toBe(second);
		expect(first.startsWith(`${eventType}:`)).toBe(true);
	});

	it("keeps a stable key for events that happen once per object", () => {
		expect(
			generateEventIdempotencyKey(EventsEnum.PAYMENT_METHOD_DELETED, "pm_123"),
		).toBe(
			generateEventIdempotencyKey(EventsEnum.PAYMENT_METHOD_DELETED, "pm_123"),
		);
	});
});

describe("subscriptionEndedEventIdempotencyKey", () => {
	it("gives the end of a subscription one key with no random part", () => {
		expect(
			subscriptionEndedEventIdempotencyKey(
				"sub_01a1e563-1178-78d7-aa95-af73558e89cf",
				1_896_134_400,
			),
		).toBe(
			"subscription.canceled:01a1e563-1178-78d7-aa95-af73558e89cf:ended:1896134400",
		);
	});
});
