import {
	CheckoutSessionMode,
	CheckoutSessionStatus,
	Currency,
	PaymentIntentStatus,
	Price,
	Product,
	TaxBehavior,
} from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { settleCheckoutForPaidIntent } from "@/core/checkout/settle-paid-checkout";
import { stripPrefix } from "@/core/db/utils";
import type { PaymentContext } from "@/core/types/context";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)(
	"checkout session supersede and currency-switch race guards (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		const registry = createTestPaymentRegistry();

		beforeAll(async () => {
			kit = await createTestDatabase(undefined, () => registry);
		}, 120_000);

		afterAll(async () => {
			registry.shutdown();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		const seedCheckoutSession = async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: "checkout-race@example.com",
				first_name: "Race",
				phone_number: "+254719000111",
			});
			const product = await kit.internalAdapter.createProduct({
				name: "Digital Pass",
				type: Product.SERVICE,
				active: true,
			});
			const price = await kit.internalAdapter.createPrice({
				product_id: product.id,
				unit_amount: 10_000,
				currency: Currency.KES,
				type: Price.ONE_TIME,
				pricing_model: "FLAT",
				active: true,
				tax_behavior: TaxBehavior.EXCLUSIVE,
			});
			const session = await kit.internalAdapter.createCheckoutSession({
				customer_id: customer.id,
				customer_email: customer.email,
				mode: CheckoutSessionMode.PAYMENT,
				currency: Currency.KES,
				success_url: "/checkout/success",
				cancel_url: "/checkout/cancel",
				line_items: [
					{
						price_id: price.id,
						quantity: 1,
					},
				],
			});
			const pi1 = await kit.internalAdapter.createPaymentIntent({
				amount: 10_000,
				currency: Currency.KES,
				customer_id: customer.id,
				provider: "daraja",
				metadata: { checkout_session_id: session.id },
			});
			const pi2 = await kit.internalAdapter.createPaymentIntent({
				amount: 10_000,
				currency: Currency.KES,
				customer_id: customer.id,
				provider: "daraja",
				metadata: { checkout_session_id: session.id },
			});
			await kit.pool.query(
				"update checkout_sessions set payment_intent_id = $1 where id = $2",
				[stripPrefix(pi2.id), stripPrefix(session.id)],
			);
			const succeededPi1 =
				(await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
					pi1.id,
					[PaymentIntentStatus.REQUIRES_CONFIRMATION],
					{
						status: PaymentIntentStatus.SUCCEEDED,
						provider_transaction_id: "MPESA_PI1_RACE",
						completed_at: new Date(),
					},
				))!;
			return { customer, session, pi1: succeededPi1, pi2 };
		};

		test("completeOpenCheckoutSession rejects completing a KES session whose payment_intent_id was superseded by another KES intent", async () => {
			const { session, pi1, pi2 } = await seedCheckoutSession();

			const wrongIntent = await kit.internalAdapter.completeOpenCheckoutSession(
				stripPrefix(session.id),
				Math.floor(Date.now() / 1000),
				undefined,
				Currency.KES,
				pi1.id,
			);
			expect(wrongIntent).toBeNull();

			const current = await kit.internalAdapter.findCheckoutSessionById(
				stripPrefix(session.id),
			);
			expect(current?.status).toBe(CheckoutSessionStatus.OPEN);

			const rightIntent = await kit.internalAdapter.completeOpenCheckoutSession(
				stripPrefix(session.id),
				Math.floor(Date.now() / 1000),
				undefined,
				Currency.KES,
				pi2.id,
			);
			expect(rightIntent?.status).toBe(CheckoutSessionStatus.COMPLETE);
		});

		test("settleCheckoutForPaidIntent refunds/credits superseded pi1 even if the session switched back to KES or expired on pi2", async () => {
			const { customer, session, pi1 } = await seedCheckoutSession();
			const context = partialFake<PaymentContext>({
				options: { version: DEFAULT_VERSION, rateLimit: { enabled: false } },
				version: DEFAULT_VERSION,
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				paymentRegistry: registry,
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				logger: partialFake<PaymentContext["logger"]>({
					info: () => {},
					warn: () => {},
					error: () => {},
				}),
			});

			const originalFindByPi =
				kit.internalAdapter.findCheckoutSessionByPaymentIntentId.bind(
					kit.internalAdapter,
				);
			const racingAdapter = {
				...kit.internalAdapter,
				findCheckoutSessionByPaymentIntentId: async (piId: string) => {
					if (stripPrefix(piId) === stripPrefix(pi1.id)) {
						return kit.internalAdapter.findCheckoutSessionById(
							stripPrefix(session.id),
						);
					}
					return originalFindByPi(piId);
				},
			};

			await settleCheckoutForPaidIntent(
				context,
				racingAdapter,
				kit.adapter,
				pi1,
				{
					apiVersion: DEFAULT_VERSION,
					requestId: "superseded-pi1",
					provider: "daraja",
					providerAccountId: "daraja:default",
					refundMode: "none",
				},
			);

			const after = await kit.internalAdapter.findCheckoutSessionById(
				stripPrefix(session.id),
			);
			expect(after?.status).toBe(CheckoutSessionStatus.OPEN);

			const { rows } = await kit.pool.query<{ balance: string }>(
				"select balance from customer_balances where customer_id = $1 and currency = 'KES'",
				[stripPrefix(customer.id)],
			);
			expect(Number(rows[0]?.balance ?? 0)).toBe(10_000);
		});
	},
);
