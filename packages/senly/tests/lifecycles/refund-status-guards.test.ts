import { refundLifecycle } from "@senly/machines/refund/refund.transition.machine";
import { describe, expect, test } from "vitest";

import { CANCELABLE_TEST_CLOCK_REFUND_STATUSES } from "@/core/test-clocks/delete";

describe("refund status guards", () => {
	test("test clock deletion cancels only refunds the lifecycle lets CANCEL", () => {
		expect(CANCELABLE_TEST_CLOCK_REFUND_STATUSES.length).toBeGreaterThan(0);
		for (const status of CANCELABLE_TEST_CLOCK_REFUND_STATUSES) {
			expect(refundLifecycle.sources({ type: "CANCEL" })).toContain(status);
		}
	});
});
