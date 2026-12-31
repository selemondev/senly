import { expect, test } from "vitest";

import { LEGACY_PROVIDER_QUEUE_SPECS } from "@/core/queue/legacy-provider-jobs";

test("migration preserves every minor unit of a queued confirmation", () => {
	const read = (amount: number | string) =>
		LEGACY_PROVIDER_QUEUE_SPECS[0]!.unsealConfirmation(
			JSON.stringify({
				confirmation: { TransID: "example", TransAmount: amount },
			}),
			"test",
			0,
		)?.amount;
	expect(read("90071992547409.90")).toBe(9007199254740990);
	expect(read(100)).toBe(100);
	expect(read("1.00")).toBe(100);
	expect(read("1.009")).toBeUndefined();
	expect(read("90071992547409.92")).toBeUndefined();
});
