import { afterEach, describe, expect, test, vi } from "vitest";

import { ack, promptJob } from "./configured-prompt";

afterEach(() => {
	vi.unstubAllGlobals();
});
const FINAL_FAILURE_CODES = [
	"1",
	"2",
	"3",
	"4",
	"8",
	"17",
	"1019",
	"1025",
	"1032",
	"1037",
	"2001",
	"2028",
	"8006",
	"SFC_IC0003",
];

describe("configured STK status checks", () => {
	test.each(FINAL_FAILURE_CODES)(
		"final code %s ends the attempt and allows a new confirmation",
		async (ResultCode) => {
			const { send, check, attempt, intent } = await promptJob({
				query: () => Response.json({ ...ack, ResultCode }),
			});
			await send();
			await check();
			expect(attempt.status).toBe("FAILED");
			expect(attempt.next_check_at).toBeNull();
			expect(intent.status).toBe("REQUIRES_CONFIRMATION");
			if (ResultCode === "1037")
				expect(attempt.last_error).toMatchObject({
					provider_code: "1037",
					code: "customer_unreachable",
				});
		},
	);
	test("a pending result keeps the same checkout reference through the next status check", async () => {
		let ResultCode = "4999";
		const { send, check, attempt, queries } = await promptJob({
			query: () => Response.json({ ...ack, ResultCode }),
		});
		await send();
		await check();
		expect(attempt.status).toBe("PENDING");
		expect(attempt.next_check_at!.getTime()).toBeGreaterThan(Date.now());
		expect(attempt.reconciliation_required_at).toBeNull();
		ResultCode = "1032";
		await check();
		expect(queries).toEqual(["checkout-1", "checkout-1"]);
		expect(attempt.status).toBe("FAILED");
	});
	test.each([429, 503])(
		"HTTP %i leaves the prompt open for a later check",
		async (status) => {
			const { send, check, attempt, intent } = await promptJob({
				query: () =>
					Response.json({ errorMessage: "private diagnostic" }, { status }),
			});
			await send();
			await expect(check()).rejects.toThrow();
			expect(intent.status).toBe("PROCESSING");
			expect(attempt.status).toBe("PENDING");
			expect(attempt.next_check_at!.getTime()).toBeGreaterThan(Date.now());
			expect(JSON.stringify(attempt.last_error)).not.toContain(
				"private diagnostic",
			);
		},
	);
	test("a final result for a different provider reference cannot fail this prompt", async () => {
		const { send, check, attempt } = await promptJob({
			query: () =>
				Response.json({
					...ack,
					CheckoutRequestID: "different",
					ResultCode: "1037",
				}),
		});
		await send();
		await check();
		expect(attempt).toMatchObject({
			status: "PENDING",
			reconciliation_required_at: expect.any(Date),
			provider_reference: "checkout-1",
		});
	});
});
