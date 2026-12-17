import { describe, expect, test } from "vitest";

import { queueAfterTransactionHook } from "@/core/context/transaction";

describe("queueAfterTransactionHook outside a transaction", () => {
	test("a hook that fails runs once and its error reaches the caller", async () => {
		let runs = 0;
		const outcome = await queueAfterTransactionHook(async () => {
			runs += 1;
			throw new Error("webhook enqueue failed");
		}).then(
			() => "resolved",
			(error: Error) => error.message,
		);

		expect({ runs, outcome }).toEqual({
			runs: 1,
			outcome: "webhook enqueue failed",
		});
	});
});
