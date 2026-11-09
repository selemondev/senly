import { describe, expect, it } from "vitest";

import { canRetryDelivery } from "../src/routes/webhook-deliveries/detail";

describe("canRetryDelivery", () => {
	it.each(["PENDING", "RETRYING", "SUCCEEDED", "FAILED"] as const)(
		"offers retry for a %s delivery, as the replay endpoint accepts it",
		(status) => {
			expect(canRetryDelivery(status)).toBe(true);
		},
	);

	it("withholds retry while the delivery is being sent", () => {
		expect(canRetryDelivery("PROCESSING")).toBe(false);
	});
});
