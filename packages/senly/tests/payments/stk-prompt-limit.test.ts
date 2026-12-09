import { createHmac } from "node:crypto";

import { ApiError, SenlyError } from "@senly/errors";
import type { PublicLogger } from "@senly/logger";
import { describe, expect, test } from "vitest";

import {
	consumeStkPromptAllowance,
	PAYMENT_PROMPT_LIMIT_EXCEEDED,
	resolveStkPromptLimits,
	STK_PROMPT_LIMIT_CEILINGS,
	STK_PROMPT_LIMITS,
} from "@/core/payments/stk-prompt-limit";
import { deriveInstanceKey } from "@/core/security/instance-key";
import type { SenlyOptions } from "@/core/types/init";
import type { RedisClient } from "@/core/types/redis";
import { partialFake } from "@/test-support/partial-fake";

const createMemoryRedis = () => {
	const hits = new Map<string, number>();
	const windows = new Map<string, number>();
	return {
		hits,
		windows,
		async consumeAll(buckets: Parameters<RedisClient["consumeAll"]>[0]) {
			const results = buckets.map(({ key, maxRequests, windowSeconds }) => {
				windows.set(key, windowSeconds);
				const count = hits.get(key) ?? 0;
				return {
					admitted: count < maxRequests,
					count,
					remaining: Math.max(0, maxRequests - count),
					reset: Date.now() + windowSeconds * 1000,
				};
			});
			if (results.every((result) => result.admitted)) {
				for (const { key } of buckets) hits.set(key, (hits.get(key) ?? 0) + 1);
			}
			return results;
		},
	};
};

const contextWith = (
	redis: ReturnType<typeof createMemoryRedis>,
	promptLimits?: SenlyOptions["promptLimits"],
) => ({
	options: { redis: partialFake<RedisClient>(redis), promptLimits },
	secret: "whsec_test",
	logger: partialFake<PublicLogger>({ logWarning: () => {} }),
});

const consume = async (
	context: ReturnType<typeof contextWith>,
	paymentLinkId: string,
	phoneNumber: string,
	testClockId: string | null = null,
) => {
	try {
		await consumeStkPromptAllowance(context, {
			paymentLinkId,
			phoneNumber,
			testClockId,
		});
		return null;
	} catch (error) {
		if (!(error instanceof ApiError)) throw error;
		return error;
	}
};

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
					phones[attempt % phones.length]!,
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

		const phoneKey = createHmac(
			"sha256",
			deriveInstanceKey("whsec_test", "stk-prompt-limit"),
		)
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

	test("a phone at its limit leaves the new link's count untouched", async () => {
		const redis = createMemoryRedis();
		const context = contextWith(redis);
		const phone = "254733000001";
		for (
			let index = 0;
			index < STK_PROMPT_LIMITS.perPhone.maxPrompts;
			index++
		) {
			expect(
				await consume(
					context,
					`cs_018f0000-0000-7000-8000-00000000002${index}`,
					phone,
				),
			).toBeNull();
		}

		const limited = await consume(
			context,
			"cs_018f0000-0000-7000-8000-000000000029",
			phone,
		);

		expect(limited?.statusCode).toBe(429);
		expect(
			redis.hits.has(
				"stk_prompts:link:cs_018f0000-0000-7000-8000-000000000029",
			),
		).toBe(false);
	});

	test("a payment on a test clock spends neither bucket", async () => {
		const redis = createMemoryRedis();
		const context = contextWith(redis);

		for (
			let attempt = 0;
			attempt <= STK_PROMPT_LIMITS.perPaymentLink.maxPrompts;
			attempt++
		) {
			expect(
				await consume(
					context,
					"inv_018f0000-0000-7000-8000-000000000030",
					"254744000001",
					"clock_018f0000-0000-7000-8000-000000000001",
				),
			).toBeNull();
		}
		expect(redis.hits.size).toBe(0);
	});
});

describe("configured prompt limits", () => {
	const uniqueLink = (index: number) =>
		`cs_018f0000-0000-7000-8000-0000000001${String(index).padStart(2, "0")}`;

	test("a per-phone limit of 2 refuses the third prompt to one phone", async () => {
		const context = contextWith(createMemoryRedis(), { perPhone: 2 });
		const phone = "254755000001";

		expect(await consume(context, uniqueLink(1), phone)).toBeNull();
		expect(await consume(context, uniqueLink(2), phone)).toBeNull();
		const limited = await consume(context, uniqueLink(3), phone);

		expect(limited?.errorCode).toBe(PAYMENT_PROMPT_LIMIT_EXCEEDED);
		expect(limited?.statusCode).toBe(429);
	});

	test("a per-link limit of 2 refuses the third prompt on one link", async () => {
		const context = contextWith(createMemoryRedis(), { perPaymentLink: 2 });

		expect(await consume(context, uniqueLink(4), "254755000011")).toBeNull();
		expect(await consume(context, uniqueLink(4), "254755000012")).toBeNull();
		expect(
			(await consume(context, uniqueLink(4), "254755000013"))?.errorCode,
		).toBe(PAYMENT_PROMPT_LIMIT_EXCEEDED);
	});

	test("a raised per-phone limit admits prompts beyond the default of 3", async () => {
		const context = contextWith(createMemoryRedis(), { perPhone: 6 });
		const phone = "254755000021";

		for (let index = 0; index < 6; index++) {
			expect(await consume(context, uniqueLink(10 + index), phone)).toBeNull();
		}
		expect((await consume(context, uniqueLink(20), phone))?.errorCode).toBe(
			PAYMENT_PROMPT_LIMIT_EXCEEDED,
		);
	});

	test("sends the configured window to both buckets", async () => {
		const redis = createMemoryRedis();
		const context = contextWith(redis, { windowMinutes: 30 });

		await consume(context, uniqueLink(30), "254755000031");

		expect([...redis.windows.values()]).toEqual([1800, 1800]);
	});

	test("keeps 5, 3 and one hour when nothing is configured", () => {
		expect(resolveStkPromptLimits(undefined)).toEqual({
			perPaymentLink: { maxPrompts: 5, windowSeconds: 3600 },
			perPhone: { maxPrompts: 3, windowSeconds: 3600 },
		});
	});

	test("accepts values exactly at the ceiling", () => {
		expect(
			resolveStkPromptLimits({
				perPaymentLink: STK_PROMPT_LIMIT_CEILINGS.perPaymentLink,
				perPhone: STK_PROMPT_LIMIT_CEILINGS.perPhone,
				windowMinutes: STK_PROMPT_LIMIT_CEILINGS.maxWindowMinutes,
			}),
		).toEqual({
			perPaymentLink: { maxPrompts: 20, windowSeconds: 86_400 },
			perPhone: { maxPrompts: 10, windowSeconds: 86_400 },
		});
	});

	test.each([
		[{ perPaymentLink: 21 }, "promptLimits.perPaymentLink is 21"],
		[{ perPhone: 11 }, "promptLimits.perPhone is 11"],
		[{ perPhone: 0 }, "promptLimits.perPhone is 0"],
		[{ perPhone: 2.5 }, "promptLimits.perPhone is 2.5"],
		[{ windowMinutes: 9 }, "promptLimits.windowMinutes is 9"],
		[{ windowMinutes: 1441 }, "promptLimits.windowMinutes is 1441"],
	])("refuses %j at startup", (promptLimits, message) => {
		expect(() => resolveStkPromptLimits(promptLimits)).toThrow(SenlyError);
		expect(() => resolveStkPromptLimits(promptLimits)).toThrow(message);
	});
});
