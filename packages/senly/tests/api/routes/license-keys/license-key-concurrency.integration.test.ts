import { ApiError, EndpointError } from "@senly/errors";
import { BenefitType } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { validateLicenseKey } from "@/core/api/routes/license-keys/index";
import { grantBenefitsForPurchase } from "@/core/benefits/grant-service";
import { createRateLimiters } from "@/core/redis/rate-limit";
import type { PaymentContext } from "@/core/types/context";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const rateLimiters = createRateLimiters({ rateLimit: { enabled: false } });

type Validation =
	| { ok: true; valid: boolean; code: string }
	| { ok: false; code: string; status: number };

describe.skipIf(skip !== null)(
	"license key validation under concurrency (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;
		let seq = 0;

		beforeAll(async () => {
			kit = await createTestDatabase();
			context = partialFake<PaymentContext & { requestId: string }>({
				options: { version: "2026-11-26" },
				version: "2026-11-26",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "license-key-concurrency",
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			});
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		const seedKey = async (limits: {
			limit_activations: number | null;
			limit_usage: number | null;
		}) => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `license-${Date.now()}-${seq}@example.com`,
				first_name: "Otieno",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			const benefit = await kit.internalAdapter.createBenefit({
				type: BenefitType.LICENSE_KEYS,
				name: `License ${seq}`,
				slug: `license-concurrency-${Date.now()}-${seq}`,
				properties: {},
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
			await kit.internalAdapter.updateLicenseKey(license.id, limits);
			return license;
		};

		const validate = async (
			key: string,
			body: { activation_label?: string; increment_usage?: number },
		): Promise<Validation> => {
			try {
				// SAFETY: better-call endpoints accept DirectEndpointInput when invoked directly with asResponse: true.
				const endpoint = validateLicenseKey(rateLimiters) as DirectEndpoint;
				const response = await endpoint({
					method: "POST",
					body: { key, ...body },
					context,
					request: new Request("https://merchant.example.com", {
						method: "POST",
					}),
					asResponse: true,
				});
				if (!(response instanceof Response)) {
					throw new Error("expected Response");
				}
				// SAFETY: validateLicenseKey returns a JSON object containing valid and code.
				const json = (await response.json()) as {
					valid: boolean;
					code: string;
				};
				return { ok: true, valid: json.valid, code: json.code };
			} catch (error) {
				const cause = error instanceof EndpointError ? error.cause : error;
				if (!(cause instanceof ApiError)) throw cause;
				return {
					ok: false,
					code: String(cause.errorCode),
					status: Number(cause.statusCode),
				};
			}
		};

		const stored = async (licenseId: string) => {
			const license = await kit.internalAdapter.findLicenseKeyById(licenseId);
			return {
				usage: license?.usage,
				validations: license?.validations,
				activations:
					await kit.internalAdapter.countLicenseKeyActivations(licenseId),
			};
		};

		test("30 concurrent activations of distinct devices never exceed limit_activations", async () => {
			const license = await seedKey({
				limit_activations: 3,
				limit_usage: null,
			});

			const outcomes = await Promise.all(
				Array.from({ length: 30 }, (_, index) =>
					validate(license.key, { activation_label: `device_${index}` }),
				),
			);

			expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(3);
			expect(
				outcomes.filter(
					(outcome) =>
						!outcome.ok && outcome.code === "LICENSE_KEY_ACTIVATION_LIMIT",
				),
			).toHaveLength(27);
			expect(await stored(license.id)).toMatchObject({ activations: 3 });
		}, 30_000);

		test("30 concurrent activations of the same device create one activation", async () => {
			const license = await seedKey({
				limit_activations: 5,
				limit_usage: null,
			});

			const outcomes = await Promise.all(
				Array.from({ length: 30 }, () =>
					validate(license.key, { activation_label: "laptop" }),
				),
			);

			expect(outcomes.every((outcome) => outcome.ok && outcome.valid)).toBe(
				true,
			);
			expect(await stored(license.id)).toMatchObject({ activations: 1 });
		}, 30_000);

		test("40 concurrent usage increments under the limit all succeed and all count", async () => {
			const license = await seedKey({
				limit_activations: null,
				limit_usage: 1_000,
			});

			const outcomes = await Promise.all(
				Array.from({ length: 40 }, () =>
					validate(license.key, { increment_usage: 3 }),
				),
			);

			expect(
				outcomes.filter((outcome) => outcome.ok && outcome.valid),
			).toHaveLength(40);
			expect(await stored(license.id)).toEqual({
				usage: 120,
				validations: 40,
				activations: 0,
			});
		}, 30_000);

		test("40 concurrent usage increments stop exactly at limit_usage", async () => {
			const license = await seedKey({
				limit_activations: null,
				limit_usage: 10,
			});

			const outcomes = await Promise.all(
				Array.from({ length: 40 }, () =>
					validate(license.key, { increment_usage: 1 }),
				),
			);

			expect(
				outcomes.filter((outcome) => outcome.ok && outcome.valid),
			).toHaveLength(10);
			expect(await stored(license.id)).toMatchObject({
				usage: 10,
				validations: 10,
			});
		}, 30_000);

		test("a request refused at the activation limit consumes no usage", async () => {
			const license = await seedKey({ limit_activations: 1, limit_usage: 100 });
			expect(
				await validate(license.key, {
					activation_label: "first",
					increment_usage: 5,
				}),
			).toMatchObject({ ok: true, valid: true });

			const refused = await validate(license.key, {
				activation_label: "second",
				increment_usage: 5,
			});

			expect(refused).toEqual({
				ok: false,
				code: "LICENSE_KEY_ACTIVATION_LIMIT",
				status: 409,
			});
			expect(await stored(license.id)).toEqual({
				usage: 5,
				validations: 1,
				activations: 1,
			});
		}, 30_000);
	},
);
