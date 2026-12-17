import { ApiError, EndpointError } from "@senly/errors";
import {
	BenefitGrantStatus,
	BenefitType,
	Currency,
	PaymentIntentStatus,
} from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import type { RateLimitResult } from "@/core/api/middlewares/rate-limit";
import { createBenefit, deleteBenefit } from "@/core/api/routes/benefits/index";
import { grantBenefitsForPurchase } from "@/core/benefits/grant-service";
import { stripPrefix } from "@/core/db/utils";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(
	async (): Promise<RateLimitResult> => ({}),
);
const rateLimiters: RateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
	validate: passthrough,
};

// STRUCTURAL: unwraps EndpointError causes from rejected test promises.
const unwrap = (thrown: unknown) =>
	thrown instanceof EndpointError ? thrown.cause : thrown;

describe.skipIf(skip !== null)(
	"benefit delete invariant (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;
		let seq = 0;

		beforeAll(async () => {
			kit = await createTestDatabase();
			// SAFETY: deleteBenefit and grantBenefitsForPurchase only read these PaymentContext fields.
			context = {
				options: { version: DEFAULT_VERSION },
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "benefit-delete-invariant-test",
				plugins: [],
				pluginEvents: {},
				logger: {
					debug: () => {},
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			} as never;
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		const remove = (id: string) => {
			// SAFETY: DirectEndpoint invokes deleteBenefit directly with a partial test context.
			const endpoint = deleteBenefit(rateLimiters) as DirectEndpoint;
			return endpoint({
				params: { id },
				context,
			});
		};

		const seedCustomer = () => {
			seq += 1;
			return kit.internalAdapter.createCustomer({
				email: `delete-${Date.now()}-${seq}@example.com`,
				first_name: "Wanjiru",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
		};

		const seedBenefit = (slug?: string) => {
			seq += 1;
			return kit.internalAdapter.createBenefit({
				type: BenefitType.CUSTOM,
				name: `Priority support ${seq}`,
				slug: slug ?? `delete-support-${Date.now()}-${seq}`,
				properties: {},
			});
		};

		const seedPaidIntent = async (customerId: string) => {
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 10_000,
				currency: Currency.KES,
				phone_number: "+254700000002",
				customer_id: customerId,
				provider: "DARAJA",
			});
			await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{ status: PaymentIntentStatus.SUCCEEDED, completed_at: new Date() },
			);
			return intent;
		};

		const seedGrant = (
			benefitId: string,
			customerId: string,
			paymentIntentId: string,
		) =>
			kit.internalAdapter.createBenefitGrant({
				benefit_id: benefitId,
				customer_id: customerId,
				payment_intent_id: paymentIntentId,
				properties: {},
			});

		const benefitRow = async (benefitId: string) => {
			const { rows } = await kit.pool.query<{
				deleted: boolean;
				active: boolean;
			}>("select deleted, active from benefits where id = $1", [
				stripPrefix(benefitId),
			]);
			return rows[0];
		};

		const grantRows = async (benefitId: string) => {
			const { rows } = await kit.pool.query<{
				status: string;
				revoked_at: Date | null;
			}>(
				"select status, revoked_at from benefit_grants where benefit_id = $1 order by status",
				[stripPrefix(benefitId)],
			);
			return rows;
		};

		test("delete with a GRANTED grant returns 409 and leaves the benefit live", async () => {
			const customer = await seedCustomer();
			const intent = await seedPaidIntent(customer.id);
			const benefit = await seedBenefit();
			const grant = await seedGrant(benefit.id, customer.id, intent.id);
			await kit.internalAdapter.updateBenefitGrantStatusIfCurrent(
				grant.id,
				[BenefitGrantStatus.PENDING],
				{ status: BenefitGrantStatus.GRANTED, granted_at: new Date() },
			);

			const error = await remove(benefit.id).then(() => null, unwrap);

			expect(error).toBeInstanceOf(ApiError);
			if (!(error instanceof ApiError)) throw new Error("expected ApiError");
			expect(error.statusCode).toBe(409);
			expect(error.errorCode).toBe("BENEFIT_HAS_ACTIVE_GRANTS");
			expect(await benefitRow(benefit.id)).toEqual({
				deleted: false,
				active: true,
			});
			expect(
				await kit.internalAdapter.findBenefitById(benefit.id),
			).not.toBeNull();
			expect((await grantRows(benefit.id)).map((row) => row.status)).toEqual([
				"GRANTED",
			]);
		});

		test("delete revokes PENDING grants and succeeds", async () => {
			const first = await seedCustomer();
			const second = await seedCustomer();
			const firstIntent = await seedPaidIntent(first.id);
			const secondIntent = await seedPaidIntent(second.id);
			const benefit = await seedBenefit();
			await seedGrant(benefit.id, first.id, firstIntent.id);
			await seedGrant(benefit.id, second.id, secondIntent.id);

			const response = await remove(benefit.id);

			expect(response).toEqual({
				id: benefit.id,
				object: "benefit",
				deleted: true,
			});
			expect(await benefitRow(benefit.id)).toEqual({
				deleted: true,
				active: false,
			});
			const grants = await grantRows(benefit.id);
			expect(grants).toHaveLength(2);
			for (const grant of grants) {
				expect(grant.status).toBe("REVOKED");
				expect(grant.revoked_at).toBeInstanceOf(Date);
			}
		});

		test("delete revokes FAILED grants", async () => {
			const customer = await seedCustomer();
			const intent = await seedPaidIntent(customer.id);
			const benefit = await seedBenefit();
			const grant = await seedGrant(benefit.id, customer.id, intent.id);
			await kit.internalAdapter.updateBenefitGrantStatusIfCurrent(
				grant.id,
				[BenefitGrantStatus.PENDING],
				{
					status: BenefitGrantStatus.FAILED,
					error: "license key issue failed",
				},
			);

			await remove(benefit.id);

			const [row] = await grantRows(benefit.id);
			expect(row?.status).toBe("REVOKED");
			expect(row?.revoked_at).toBeInstanceOf(Date);
		});

		test("delete racing a grant: exactly one wins", async () => {
			const customer = await seedCustomer();
			const intent = await seedPaidIntent(customer.id);

			for (let iteration = 0; iteration < 20; iteration++) {
				const benefit = await seedBenefit();
				await seedGrant(benefit.id, customer.id, intent.id);

				const [deleteError] = await Promise.all([
					remove(benefit.id).then(() => null, unwrap),
					grantBenefitsForPurchase(context, {
						customerId: customer.id,
						benefitIds: [benefit.id],
						paymentIntentId: intent.id,
					}),
				]);

				const statuses = (await grantRows(benefit.id)).map((row) => row.status);
				const row = await benefitRow(benefit.id);

				if (deleteError === null) {
					expect(row?.deleted).toBe(true);
					expect(statuses).not.toContain("GRANTED");
				} else {
					expect(deleteError).toBeInstanceOf(ApiError);
					if (!(deleteError instanceof ApiError))
						throw new Error("expected ApiError");
					expect(deleteError.errorCode).toBe("BENEFIT_HAS_ACTIVE_GRANTS");
					expect(row?.deleted).toBe(false);
					expect(statuses).toEqual(["GRANTED"]);
				}
			}
		}, 60_000);

		test("the slug is reusable after delete", async () => {
			const slug = `reusable-${Date.now()}`;
			const benefit = await seedBenefit(slug);
			await remove(benefit.id);

			// SAFETY: DirectEndpoint invokes createBenefit directly with a partial test context.
			const create = createBenefit(rateLimiters) as DirectEndpoint;
			// SAFETY: createBenefit returns the created benefit with id and slug.
			const recreated = (await create({
				body: { type: "CUSTOM", name: "Priority support", slug },
				context,
			})) as { id: string; slug: string };

			expect(recreated.slug).toBe(slug);
			expect(recreated.id).not.toBe(benefit.id);
		});
	},
);
