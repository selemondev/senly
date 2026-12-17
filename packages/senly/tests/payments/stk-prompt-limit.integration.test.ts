import { createHmac } from "node:crypto";

import { ApiError } from "@senly/errors";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
	consumeStkPromptAllowance,
	PAYMENT_PROMPT_LIMIT_EXCEEDED,
	STK_PROMPT_LIMITS,
} from "@/core/payments/stk-prompt-limit";
import { deriveInstanceKey } from "@/core/security/instance-key";
import { partialFake } from "@/test-support/partial-fake";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

const skip = redisUnavailableReason();
const SECRET = "whsec_test";
const KEY_PREFIX = "stk-test:";

describe.skipIf(skip !== null)("STK prompt allowance (real Redis)", () => {
	let redis: TestRedis;
	let raw: Redis;
	let context: Parameters<typeof consumeStkPromptAllowance>[0];
	let run = 0;

	beforeAll(async () => {
		redis = await createTestRedis();
		raw = new Redis({ host: redis.host, port: redis.port, lazyConnect: true });
		await raw.connect();
		context = {
			options: {
				redis: ioRedisAdapter({ client: raw, keyPrefix: KEY_PREFIX }),
			},
			secret: SECRET,
			logger: partialFake<
				Parameters<typeof consumeStkPromptAllowance>[0]["logger"]
			>({ logWarning: () => {} }),
		};
	}, 60_000);

	afterAll(async () => {
		raw?.disconnect();
		await redis?.teardown();
	});

	const uniqueLink = () => {
		run += 1;
		return `inv_${run}_${Math.random().toString(36).slice(2, 10)}`;
	};
	const uniquePhone = () =>
		`+2547${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;

	const linkCount = (paymentLinkId: string) =>
		raw.zcard(`${KEY_PREFIX}stk_prompts:link:${paymentLinkId}`);
	const phoneCount = (phoneNumber: string) =>
		raw.zcard(
			`${KEY_PREFIX}stk_prompts:phone:${createHmac("sha256", deriveInstanceKey(SECRET, "stk-prompt-limit")).update(phoneNumber).digest("hex")}`,
		);

	const prompt = async (paymentLinkId: string, phoneNumber: string) => {
		try {
			await consumeStkPromptAllowance(context, {
				paymentLinkId,
				phoneNumber,
				testClockId: null,
			});
			return null;
		} catch (error) {
			if (!(error instanceof ApiError)) throw error;
			return error;
		}
	};

	it("refuses a phone at its limit without spending the link's allowance", async () => {
		const phone = uniquePhone();
		for (
			let index = 0;
			index < STK_PROMPT_LIMITS.perPhone.maxPrompts;
			index++
		) {
			expect(await prompt(uniqueLink(), phone)).toBeNull();
		}

		const link = uniqueLink();
		const refused = await prompt(link, phone);

		expect(refused?.statusCode).toBe(429);
		expect(refused?.errorCode).toBe(PAYMENT_PROMPT_LIMIT_EXCEEDED);
		expect(await linkCount(link)).toBe(0);
		expect(await phoneCount(phone)).toBe(STK_PROMPT_LIMITS.perPhone.maxPrompts);
	});

	it("refuses a link at its limit without spending the phone's allowance", async () => {
		const link = uniqueLink();
		for (
			let index = 0;
			index < STK_PROMPT_LIMITS.perPaymentLink.maxPrompts;
			index++
		) {
			expect(await prompt(link, uniquePhone())).toBeNull();
		}

		const phone = uniquePhone();
		const refused = await prompt(link, phone);

		expect(refused?.statusCode).toBe(429);
		expect(await phoneCount(phone)).toBe(0);
		expect(await linkCount(link)).toBe(
			STK_PROMPT_LIMITS.perPaymentLink.maxPrompts,
		);
	});

	it("counts an allowed prompt once in the link bucket and once in the phone bucket", async () => {
		const link = uniqueLink();
		const phone = uniquePhone();

		expect(await prompt(link, phone)).toBeNull();

		expect(await linkCount(link)).toBe(1);
		expect(await phoneCount(phone)).toBe(1);
	});

	it("admits exactly the link's limit when many phones pay one link at once", async () => {
		const link = uniqueLink();
		const phones = Array.from({ length: 20 }, uniquePhone);

		const results = await Promise.all(
			phones.map((phone) => prompt(link, phone)),
		);

		expect(results.filter((result) => result === null)).toHaveLength(
			STK_PROMPT_LIMITS.perPaymentLink.maxPrompts,
		);
		expect(await linkCount(link)).toBe(
			STK_PROMPT_LIMITS.perPaymentLink.maxPrompts,
		);
		const phoneCounts = await Promise.all(phones.map(phoneCount));
		expect(phoneCounts.reduce((sum, count) => sum + count, 0)).toBe(
			STK_PROMPT_LIMITS.perPaymentLink.maxPrompts,
		);
	});

	it("admits exactly the phone's limit when one phone pays many links at once", async () => {
		const phone = uniquePhone();
		const links = Array.from({ length: 20 }, uniqueLink);

		const results = await Promise.all(links.map((link) => prompt(link, phone)));

		expect(results.filter((result) => result === null)).toHaveLength(
			STK_PROMPT_LIMITS.perPhone.maxPrompts,
		);
		expect(await phoneCount(phone)).toBe(STK_PROMPT_LIMITS.perPhone.maxPrompts);
		const linkCounts = await Promise.all(links.map(linkCount));
		expect(linkCounts.reduce((sum, count) => sum + count, 0)).toBe(
			STK_PROMPT_LIMITS.perPhone.maxPrompts,
		);
	});
});
