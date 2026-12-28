import { afterEach, describe, expect, test, vi } from "vitest";

import {
	ack,
	disconnected,
	invalidPhone,
	promptJob,
} from "./configured-prompt";

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("payment progress for configured phone prompts", () => {
	test("a throwing listener cannot interrupt a masked request and acceptance or duplicate it on retry", async () => {
		const { context, events, send, pushes, attempt } = await promptJob();
		context.runtimeEvents.subscribe(() => {
			throw new Error("listener failed");
		});
		await send();
		await send();
		expect(pushes).toHaveLength(1);
		expect(attempt.status).toBe("PENDING");
		expect(events).toMatchObject([
			{
				type: "payment_intent.prompt_requested",
				data: {
					resource: { id: "pi_1", amount: 10000, currency: "KES" },
					details: { phone: "07••••3813" },
				},
			},
			{ type: "payment_intent.prompt_accepted" },
		]);
		const data = JSON.stringify(events);
		expect(data).not.toContain("712343813");
		expect(data).not.toContain(ack.CheckoutRequestID);
		expect(data).not.toContain(attempt.reference!);
	});
	test("a rejected prompt carries the saved public failure", async () => {
		const { events, send, attempt } = await promptJob({ push: invalidPhone });
		await send();
		expect(attempt.status).toBe("FAILED");
		expect(attempt.last_error).toMatchObject({ code: "invalid_phone_number" });
		expect(events[1]).toMatchObject({
			type: "payment_intent.prompt_rejected",
			data: { resource: { last_error: attempt.last_error } },
		});
		expect(JSON.stringify(events)).not.toContain("Invalid PhoneNumber");
	});
	test("an unanswered prompt signals uncertainty", async () => {
		const { events, send } = await promptJob({ push: disconnected });
		await send();
		expect(events.map((e) => e.type)).toEqual([
			"payment_intent.prompt_requested",
			"payment_intent.prompt_unconfirmed",
		]);
	});
	test.each(["pending", "unavailable"] as const)(
		"a query with outcome %s reports the saved retry time",
		async (outcome) => {
			const { events, send, check, attempt } = await promptJob({
				query: outcome === "unavailable" ? disconnected : undefined,
			});
			await send();
			if (outcome === "unavailable") await expect(check()).rejects.toThrow();
			else await check();
			expect(attempt.status).toBe("PENDING");
			expect(events.slice(2)).toMatchObject([
				{ type: "payment_intent.verified", data: { details: { outcome } } },
				{
					type: "payment_intent.retry_scheduled",
					data: {
						details: { next_attempt_at: attempt.next_check_at!.toISOString() },
					},
				},
			]);
		},
	);
	test("a confirmed refusal reports failure without another check", async () => {
		const { events, send, check, attempt } = await promptJob({
			query: () => Response.json({ ...ack, ResultCode: "1037" }),
		});
		await send();
		await check();
		expect(events.slice(2)).toMatchObject([
			{
				type: "payment_intent.verified",
				data: {
					details: { outcome: "failed" },
					resource: { last_error: attempt.last_error },
				},
			},
		]);
	});
});
