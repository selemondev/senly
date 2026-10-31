import { createHmac } from "node:crypto";

import { ApiError } from "@senly/errors";
import { describe, expect, test } from "vitest";

import {
	consumeStkPromptAllowance,
	PAYMENT_PROMPT_LIMIT_EXCEEDED,
	STK_PROMPT_LIMITS,
} from "@/core/payments/stk-prompt-limit";
import type { RedisClient } from "@/core/types/redis";

const createMemoryRedis = () => {
	const hits = new Map<string, number>();
	return {
		hits,
		async consume(key: string, maxRequests: number, windowSeconds: number) {
			const count = (hits.get(key) ?? 0) + 1;
			const admitted = count <= maxRequests;
			if (admitted) hits.set(key, count);
			return {
				admitted,
				count: Math.min(count, maxRequests),
				remaining: Math.max(0, maxRequests - count),
				reset: windowSeconds * 1000,
			};
		},
	};
};

const contextWith = (redis: ReturnType<typeof createMemoryRedis>) => ({
	options: { redis: redis as unknown as RedisClient },
	secret: "whsec_test",
	logger: { logWarning: () => {} } as never,
});

const consume = (
	context: ReturnType<typeof contextWith>,
	paymentLinkId: string,
	phoneNumber: string,
) =>
	consumeStkPromptAllowance(context, { paymentLinkId, phoneNumber }).then(
		() => null,
		(error: unknown) => {
			if (!(error instanceof ApiError)) throw error;
			return error;
		},
	);

describe("consumeStkPromptAllowance", () => {
	test("counts prompts per paying link, so an invoice and a checkout session keep separate budgets", async () => {
		const redis = createMemoryRedis();
		const context = contextWith(redis);
		const phones = ["254711000001", "254711000002", "254711000003"];

		for (
			let attempt = 0;
			attempt < STK_PROMPT_LIMITS.perPaymentLink.maxPrompts;
			attempt++
		) {
			expect(
				await consume(
					context,
					"inv_018f0000-0000-7000-8000-000000000001",
					phones[attempt % phones.length] as string,
				),
			).toBeNull();
		}

		const limited = await consume(
			context,
			"inv_018f0000-0000-7000-8000-000000000001",
			"254711000004",
		);
		expect(limited?.errorCode).toBe(PAYMENT_PROMPT_LIMIT_EXCEEDED);
		expect(limited?.statusCode).toBe(429);

		expect(
			await consume(
				context,
				"cs_018f0000-0000-7000-8000-000000000001",
				"254711000005",
			),
		).toBeNull();
		expect([...redis.hits.keys()]).toContain(
			"stk_prompts:link:cs_018f0000-0000-7000-8000-000000000001",
		);
	});

	test("shares the per-phone budget across an invoice and a checkout session", async () => {
		const context = contextWith(createMemoryRedis());
		const phone = "254722000001";

		expect(
			await consume(context, "inv_018f0000-0000-7000-8000-000000000002", phone),
		).toBeNull();
		expect(
			await consume(context, "cs_018f0000-0000-7000-8000-000000000002", phone),
		).toBeNull();
		expect(
			await consume(context, "cs_018f0000-0000-7000-8000-000000000003", phone),
		).toBeNull();

		const limited = await consume(
			context,
			"cs_018f0000-0000-7000-8000-000000000004",
			phone,
		);
		expect(limited?.errorCode).toBe(PAYMENT_PROMPT_LIMIT_EXCEEDED);
	});

	test("counts 0742…, 254742… and +254742… in one per-phone bucket keyed on +254742…", async () => {
		const redis = createMemoryRedis();
		const context = contextWith(redis);
		const spellings = ["0742643813", "254742643813", "+254742643813"];

		for (const [index, phone] of spellings.entries()) {
			expect(
				await consume(
					context,
					`cs_018f0000-0000-7000-8000-00000000001${index}`,
					phone,
				),
			).toBeNull();
		}

		const phoneKey = createHmac("sha256", "whsec_test")
			.update("+254742643813")
			.digest("hex");
		expect(redis.hits.get(`stk_prompts:phone:${phoneKey}`)).toBe(3);
		expect(
			(
				await consume(
					context,
					"cs_018f0000-0000-7000-8000-000000000019",
					"0742 643 813",
				)
			)?.errorCode,
		).toBe(PAYMENT_PROMPT_LIMIT_EXCEEDED);
	});
});
