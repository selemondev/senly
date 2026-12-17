import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { BenefitType } from "@senly/shared";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { grantBenefitsForPurchase } from "@/core/benefits/grant-service";
import { createSenly } from "@/core/init";
import { resetRedis } from "@/core/redis";
import { tunnelEventsToken } from "@/core/security";
import type { PaymentContext } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

const unavailable = integrationUnavailableReason() ?? redisUnavailableReason();
const BASE_URL = "http://localhost:3000";
const OFFICE_ADDRESS = "203.0.113.7";
const OTHER_ADDRESS = "203.0.113.8";
const BATCH = 50;
const SECRET =
	"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a";
const ENV_OVERRIDES = {
	NODE_ENV: "development",
	SENLY_SECRET: SECRET,
	DARAJA_CONSUMER_KEY: "test-consumer-key",
	DARAJA_CONSUMER_SECRET: "test-consumer-secret",
	DARAJA_BUSINESS_SHORT_CODE: "174379",
	DARAJA_PASS_KEY: "test-pass-key",
} satisfies Record<string, string>;

type ValidateResponseBody = {
	valid?: boolean;
	code?: string;
	error?: { code?: string };
};

type Answer = {
	status: number;
	valid: boolean | null;
	code: string | null;
	retryAfter: string | null;
	limit: string | null;
	remaining: string | null;
};

describe.skipIf(unavailable !== null)(
	"license key validation under the rate limit (real PostgreSQL + Redis)",
	() => {
		let database: TestDatabase;
		let redis: TestRedis;
		let client: Redis;
		let senly: Payment<SenlyOptions>;
		let context: PaymentContext;
		let licenseKey: string;
		const savedEnv: Record<string, string | undefined> = {};

		beforeAll(async () => {
			for (const [key, value] of Object.entries(ENV_OVERRIDES)) {
				savedEnv[key] = process.env[key];
				process.env[key] = value;
			}
			database = await createTestDatabase();
			redis = await createTestRedis();
			client = new Redis({
				host: redis.host,
				port: redis.port,
				lazyConnect: true,
				maxRetriesPerRequest: null,
			});
			await client.connect();
			resetRedis();
			senly = createSenly<SenlyOptions>({
				appName: "license-validate-rate-limit",
				baseURL: BASE_URL,
				version: DEFAULT_VERSION,
				database: () => database.adapter,
				redis: ioRedisAdapter({ client }),
				trustedIpHeaders: ["x-forwarded-for"],
			});
			context = await senly.$context;

			const customer = await context.internalAdapter.createCustomer({
				email: "validate-limit@example.com",
				first_name: "Otieno",
				phone_number: "+254700000451",
			});
			const benefit = await context.internalAdapter.createBenefit({
				type: BenefitType.LICENSE_KEYS,
				name: "Desktop app",
				slug: "validate-limit-desktop-app",
				properties: {},
			});
			await grantBenefitsForPurchase(context, {
				customerId: customer.id,
				benefitIds: [benefit.id],
			});
			const [grant] =
				await context.internalAdapter.findGrantedBenefitGrantsByCustomer(
					customer.id,
				);
			const [license] = await context.internalAdapter.findLicenseKeysByGrant(
				grant?.id ?? "",
			);
			if (!license) throw new Error("no license key was issued");
			licenseKey = license.key;
		}, 120_000);

		afterAll(async () => {
			await senly?.close();
			resetRedis();
			client?.disconnect();
			await redis?.teardown();
			await database?.teardown();
			for (const [key, value] of Object.entries(savedEnv)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}, 120_000);

		const validate = async (address: string, key: string): Promise<Answer> => {
			const response = await senly.handler(
				new Request(`${BASE_URL}/api/billing/license_keys/validate`, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						"x-forwarded-for": address,
					},
					body: JSON.stringify({ key }),
				}),
			);
			// SAFETY: license validation responses return a JSON object matching ValidateResponseBody.
			const json = (await response.json()) as ValidateResponseBody;
			return {
				status: response.status,
				valid: json.valid ?? null,
				code: json.code ?? json.error?.code ?? null,
				retryAfter: response.headers.get("retry-after"),
				limit: response.headers.get("x-ratelimit-limit"),
				remaining: response.headers.get("x-ratelimit-remaining"),
			};
		};

		const validateMany = async (
			address: string,
			key: string,
			count: number,
		): Promise<Answer[]> => {
			const answers: Answer[] = [];
			for (let sent = 0; sent < count; sent += BATCH) {
				const size = Math.min(BATCH, count - sent);
				answers.push(
					...(await Promise.all(
						Array.from({ length: size }, () => validate(address, key)),
					)),
				);
			}
			return answers;
		};

		it("answers 600 validations in one minute from one address without a single 429", async () => {
			const answers = await validateMany(OFFICE_ADDRESS, licenseKey, 600);

			expect(answers.filter((answer) => answer.status === 429)).toHaveLength(0);
			expect(
				answers.every(
					(answer) =>
						answer.status === 200 &&
						answer.valid === true &&
						answer.code === "VALID",
				),
			).toBe(true);
			expect(new Set(answers.map((answer) => answer.limit))).toEqual(
				new Set(["1000"]),
			);
		}, 120_000);

		it("keeps validation traffic out of the read allowance of the same address", async () => {
			const read = await senly.handler(
				new Request(`${BASE_URL}/api/billing/customers`, {
					headers: {
						"x-forwarded-for": OFFICE_ADDRESS,
						authorization: `Bearer ${tunnelEventsToken(SECRET)}`,
					},
				}),
			);

			expect(read.headers.get("x-ratelimit-limit")).toBe("500");
			expect(read.headers.get("x-ratelimit-remaining")).toBe("499");
		});

		it("answers 429 with Retry-After from the 1001st validation, and only to that address", async () => {
			const answers = await validateMany(OTHER_ADDRESS, "lk_unknown", 1_001);

			const rejected = answers.filter((answer) => answer.status === 429);
			expect(rejected).toHaveLength(1);
			expect(answers.slice(0, 1_000).every((a) => a.status === 200)).toBe(true);
			expect(rejected[0]).toMatchObject({
				code: "RATE_LIMIT_EXCEEDED",
				remaining: "0",
			});
			expect(Number(rejected[0]?.retryAfter)).toBeGreaterThanOrEqual(1);
			expect(Number(rejected[0]?.retryAfter)).toBeLessThanOrEqual(60);

			const officeAgain = await validate(OFFICE_ADDRESS, licenseKey);
			expect(officeAgain.status).toBe(200);
		}, 120_000);
	},
);
