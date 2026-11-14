import {
	BenefitGrantStatus,
	BenefitType,
	Currency,
	Product,
} from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { grantBenefitsForPurchase } from "@/core/benefits/grant-service";
import { findBenefitPortalCustomerId } from "@/core/benefits/portal-session";
import { productCreateRequestSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const SECRET = "benefits-ready-email-test-secret-0123456789";
const BASE_URL = "https://merchant.example.com";

type QueuedEmail = {
	name: string;
	data: {
		type: string;
		to: string;
		customer_id: string;
		data: { portal_link: string };
	};
};

describe.skipIf(skip !== null)(
	"benefits-ready email after a purchase (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let queued: QueuedEmail[];
		let failQueue: boolean;
		let seq = 0;

		const buildContext = (): PaymentContext => {
			const queues = {
				email: {
					add: async (name: string, data: QueuedEmail["data"]) => {
						if (failQueue) throw new Error("redis is unreachable");
						queued.push({ name, data });
						return { id: `job-${queued.length}` };
					},
				},
			} as unknown as InternalQueues;
			// SAFETY: grantBenefitsForPurchase reads only these context fields.
			return {
				options: { version: DEFAULT_VERSION },
				version: DEFAULT_VERSION,
				appName: "test",
				secret: SECRET,
				baseURL: BASE_URL,
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: queues,
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				logger: {
					debug: () => {},
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			} as unknown as PaymentContext;
		};

		beforeAll(async () => {
			kit = await createTestDatabase();
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			queued = [];
			failQueue = false;
		}, 60_000);

		const seedCustomer = (email?: string) => {
			seq += 1;
			return kit.internalAdapter.createCustomer({
				email: email ?? `ready-${Date.now()}-${seq}@example.com`,
				first_name: "Akinyi",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
		};

		const seedProductWithBenefits = async (count: number) => {
			seq += 1;
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Bundle ${Date.now()}-${seq}`,
					type: Product.SERVICE,
				}),
			);
			const benefitIds: string[] = [];
			for (let index = 0; index < count; index += 1) {
				const benefit = await kit.internalAdapter.createBenefit({
					type: BenefitType.CUSTOM,
					name: `Perk ${seq}-${index}`,
					slug: `perk-${Date.now()}-${seq}-${index}`,
					properties: {},
				});
				await kit.internalAdapter.attachProductBenefit(product.id, benefit.id);
				benefitIds.push(benefit.id);
			}
			return { product, benefitIds };
		};

		const seedIntent = (customerId: string) =>
			kit.internalAdapter.createPaymentIntent({
				amount: 10_000,
				currency: Currency.KES,
				phone_number: "+254700000002",
				customer_id: customerId,
				provider: "DARAJA",
			});

		const purchase = async (customerId: string, productId: string) => {
			const intent = await seedIntent(customerId);
			await grantBenefitsForPurchase(buildContext(), {
				customerId,
				productIds: [productId],
				paymentIntentId: intent.id,
			});
			return kit.internalAdapter.findBenefitGrantsByPaymentIntent(intent.id);
		};

		test("a purchase of three benefits queues one email whose link opens the benefit portal", async () => {
			const customer = await seedCustomer();
			const { product } = await seedProductWithBenefits(3);

			const grants = await purchase(customer.id, product.id);

			expect(grants).toHaveLength(3);
			expect(grants.map((grant) => grant.status)).toEqual([
				BenefitGrantStatus.GRANTED,
				BenefitGrantStatus.GRANTED,
				BenefitGrantStatus.GRANTED,
			]);
			expect(queued).toHaveLength(1);
			const [email] = queued;
			expect(email?.name).toBe("email:benefits.ready");
			expect(email?.data).toMatchObject({
				type: "benefits.ready",
				to: customer.email,
				customer_id: customer.id,
			});
			const link = new URL(email?.data.data.portal_link ?? "");
			expect(link.origin).toBe(BASE_URL);
			expect(link.pathname.startsWith("/benefits/")).toBe(true);
			const token = link.pathname.slice("/benefits/".length);
			expect(
				await findBenefitPortalCustomerId(
					{ secret: SECRET, internalAdapter: kit.internalAdapter },
					token,
				),
			).toBe(customer.id);
		});

		test("replaying the same purchase grants nothing new and queues no second email", async () => {
			const customer = await seedCustomer();
			const { product } = await seedProductWithBenefits(3);
			const intent = await seedIntent(customer.id);
			const input = {
				customerId: customer.id,
				productIds: [product.id],
				paymentIntentId: intent.id,
			};

			await grantBenefitsForPurchase(buildContext(), input);
			await grantBenefitsForPurchase(buildContext(), input);

			expect(queued).toHaveLength(1);
		});

		test("a customer with no email address gets no email and keeps the grants", async () => {
			const customer = await seedCustomer("");
			const { product } = await seedProductWithBenefits(3);

			const grants = await purchase(customer.id, product.id);

			expect(queued).toEqual([]);
			expect(grants).toHaveLength(3);
			for (const grant of grants) {
				expect(grant.status).toBe(BenefitGrantStatus.GRANTED);
			}
		});

		test("a queue error leaves every grant GRANTED", async () => {
			const customer = await seedCustomer();
			const { product } = await seedProductWithBenefits(3);
			failQueue = true;

			const grants = await purchase(customer.id, product.id);

			expect(queued).toEqual([]);
			expect(grants).toHaveLength(3);
			for (const grant of grants) {
				expect(grant.status).toBe(BenefitGrantStatus.GRANTED);
			}
			const granted =
				await kit.internalAdapter.findGrantedBenefitGrantsByCustomer(
					customer.id,
				);
			expect(granted).toHaveLength(3);
		});
	},
);
