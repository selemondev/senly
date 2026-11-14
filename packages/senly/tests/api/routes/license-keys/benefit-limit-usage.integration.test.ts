import { BenefitType } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { validateLicenseKey } from "@/core/api/routes/license-keys/index";
import { grantBenefitsForPurchase } from "@/core/benefits/grant-service";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
	validate: passthrough,
} as unknown as RateLimiters;

type DirectEndpoint = (input: Record<string, unknown>) => Promise<unknown>;

describe.skipIf(skip !== null)(
	"license key benefit limit_usage (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			context = {
				options: { version: "2026-08-27" },
				version: "2026-08-27",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "license-key-benefit-limit-usage",
				plugins: [],
				pluginEvents: {},
				logger: {
					debug: () => {},
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			} as unknown as PaymentContext;
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		const issueKey = async (properties: Record<string, unknown>) => {
			const suffix = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
			const customer = await kit.internalAdapter.createCustomer({
				email: `limit-usage-${suffix}@example.com`,
				first_name: "Akinyi",
				phone_number: `+2547${String(Math.round(Math.random() * 1e8)).padStart(8, "0")}`,
			});
			const benefit = await kit.internalAdapter.createBenefit({
				type: BenefitType.LICENSE_KEYS,
				name: `Limit usage ${suffix}`,
				slug: `limit-usage-${suffix}`,
				properties,
			});
			await grantBenefitsForPurchase(context, {
				customerId: customer.id,
				benefitIds: [benefit.id],
			});
			const [grant] =
				await kit.internalAdapter.findGrantedBenefitGrantsByCustomer(
					customer.id,
				);
			const [license] = await kit.internalAdapter.findLicenseKeysByGrant(
				grant?.id ?? "",
			);
			if (!license) throw new Error("no license key was issued");
			return license;
		};

		const validate = async (key: string, increment_usage: number) => {
			const response = (await (
				validateLicenseKey(rateLimiters) as unknown as DirectEndpoint
			)({
				method: "POST",
				body: { key, increment_usage },
				context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
				}),
				asResponse: true,
			})) as Response;
			return (await response.json()) as { valid: boolean; code: string };
		};

		test("a benefit with limit_usage 1000 issues keys that start with 1000", async () => {
			const first = await issueKey({ prefix: "ACME", limit_usage: 1000 });
			const second = await issueKey({ limit_usage: 1000 });

			expect(first.limit_usage).toBe(1000);
			expect(second.limit_usage).toBe(1000);
			expect(first.usage).toBe(0);
		});

		test("a benefit without limit_usage issues keys with no usage limit", async () => {
			const license = await issueKey({ prefix: "ACME" });

			expect(license.limit_usage).toBeNull();
		});

		test("the 1,001st unit of usage is refused with LICENSE_KEY_USAGE_LIMIT", async () => {
			const license = await issueKey({ limit_usage: 1000 });

			expect(await validate(license.key, 1000)).toMatchObject({
				valid: true,
			});
			expect(await validate(license.key, 1)).toMatchObject({
				valid: false,
				code: "LICENSE_KEY_USAGE_LIMIT",
			});
			const stored = await kit.internalAdapter.findLicenseKeyById(license.id);
			expect(stored?.usage).toBe(1000);
		});
	},
);
