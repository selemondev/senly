import { afterEach, describe, expect, test, vi } from "vitest";

import { disconnected, invalidPhone, promptJob } from "./configured-prompt";

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("configured prompt initiation", () => {
	test.each([
		["a lost connection", disconnected],
		["a gateway timeout", () => Response.json({}, { status: 504 })],
		["an unreadable reply", () => new Response("<html>Maintenance</html>")],
		[
			"an incomplete acknowledgement",
			() => Response.json({ ResponseCode: "0", MerchantRequestID: "first" }),
		],
		[
			"an unknown error code",
			() => Response.json({ errorCode: "unknown" }, { status: 400 }),
		],
	] as const)("%s leaves a single send for reconciliation", async (_, push) => {
		const { send, attempt, pushes, intent } = await promptJob({ push });
		expect((await send()).status).toBe("outcome_unknown");
		await send();
		expect(pushes).toHaveLength(1);
		expect(intent.status).toBe("PROCESSING");
		expect(attempt).toMatchObject({
			status: "OUTCOME_UNKNOWN",
			provider_reference: null,
			reconciliation_required_at: expect.any(Date),
			next_check_at: expect.any(Date),
		});
	});
	test("a documented refusal saves the public error and preserves the provider code", async () => {
		const { send, attempt, pushes, intent } = await promptJob({
			push: invalidPhone,
		});
		expect((await send()).status).toBe("refused");
		await send();
		expect(pushes).toHaveLength(1);
		expect(intent.status).toBe("REQUIRES_CONFIRMATION");
		expect(attempt).toMatchObject({
			status: "FAILED",
			next_check_at: null,
			reconciliation_required_at: null,
			last_error: {
				type: "invalid_request_error",
				code: "invalid_phone_number",
				provider_code: "400.002.02",
			},
		});
		expect(JSON.stringify([attempt.last_error, attempt.raw])).not.toContain(
			"Invalid PhoneNumber",
		);
	});
});
