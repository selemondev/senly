import { benefitFulfillmentLifecycle } from "@senly/machines/benefit_fulfillment/benefit_fulfillment.transition.machine";
import { describe, expect, test } from "vitest";

import {
	FIRST_FAILURE_FULFILLMENT_STATUSES,
	RETRIABLE_FAILED_FULFILLMENT_STATUSES,
	STALE_PENDING_FULFILLMENT_STATUSES,
} from "@/core/benefits/fulfillment-events";

const expectNarrowerGuard = (
	narrow: readonly string[],
	sources: readonly string[],
) => {
	expect(narrow.length).toBeGreaterThan(0);
	for (const status of narrow) expect(sources).toContain(status);
};

describe("benefit fulfillment status guards narrower than their lifecycle event", () => {
	test.each([
		[
			"a first delivery failure",
			FIRST_FAILURE_FULFILLMENT_STATUSES,
			benefitFulfillmentLifecycle.sources({ type: "DELIVER_FAILED" }),
		],
		[
			"giving up on a stale pending delivery",
			STALE_PENDING_FULFILLMENT_STATUSES,
			benefitFulfillmentLifecycle.sources({ type: "GIVE_UP" }),
		],
		[
			"giving up on a failed delivery",
			RETRIABLE_FAILED_FULFILLMENT_STATUSES,
			benefitFulfillmentLifecycle.sources({ type: "GIVE_UP" }),
		],
		[
			"retrying a failed delivery",
			RETRIABLE_FAILED_FULFILLMENT_STATUSES,
			benefitFulfillmentLifecycle.sources({ type: "RETRY" }),
		],
	])("%s stay within the lifecycle sources", (_, narrow, sources) => {
		expectNarrowerGuard(narrow, sources);
	});
});
