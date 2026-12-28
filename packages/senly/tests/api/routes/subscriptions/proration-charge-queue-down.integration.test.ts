import { once } from "node:events";
import { createServer } from "node:net";

import {
	CollectionMethod,
	Currency,
	PaymentIntentStatus,
	Price,
	Product,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as z from "zod";

import { startSubscriptionProrationAutoCharge } from "@/core/api/routes/subscriptions/index";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { stripPrefix } from "@/core/db/utils";
import { createQueues } from "@/core/queue/queues/queue.config";
import {
	priceCreateSchema,
	productCreateRequestSchema,
	subscriptionItemCreateSchema,
} from "@/core/schemas";
import { SUBSCRIPTION_PRORATION_UPDATE_PURPOSE } from "@/core/subscriptions/proration";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import { createSettlementFixture } from "@/test-support/configured-settlement";
import {
	createInactivePaymentRegistry,
	inactiveRefusal,
} from "@/test-support/inactive-payment-registry";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const closedPort = async () => {
	const server = createServer().listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	server.close();
	await once(server, "close");
	const parsed = z.object({ port: z.number() }).safeParse(address);
	if (!parsed.success) {
		throw new Error("no TCP port was assigned");
	}
	return parsed.data.port;
};

const { settlementRegistry } = await createSettlementFixture();

describe.skipIf(integrationUnavailableReason() !== null)(
	"proration auto-charge with the payment queue unreachable (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let queues: InternalQueues;
		let port: number;
		const queueErrors: Error[] = [];

		beforeAll(async () => {
			kit = await createTestDatabase("2026-11-26", () => settlementRegistry);
			port = await closedPort();
			queues = createQueues({
				connection: {
					host: "127.0.0.1",
					port,
					retryStrategy: () => null,
				},
				prefix: `proration-queue-down-${port}`,
			});
			for (const queue of Object.values(queues)) {
				queue.on("error", (error: Error) => queueErrors.push(error));
			}
		}, 120_000);

		afterAll(async () => {
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await kit?.teardown();
		}, 120_000);

		const seedProrationInvoice = async () => {
			const phone = `+2547${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
			const customer = await kit.internalAdapter.createCustomer({
				email: `proration-queue-down-${crypto.randomUUID()}@example.com`,
				first_name: "Achieng",
				phone_number: phone,
			});
			const method = await kit.internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				payer: { type: "phone", value: phone },
				provider: "daraja",
			});
			const newPrice = async () => {
				const product = await kit.internalAdapter.createProduct(
					productCreateRequestSchema.parse({
						name: `Plan ${crypto.randomUUID()}`,
						type: Product.SERVICE,
					}),
				);
				return kit.internalAdapter.createPrice(
					priceCreateSchema.parse({
						product_id: product.id,
						unit_amount: 30_000,
						currency: Currency.KES,
						type: Price.RECURRING,
						billing_interval: "MONTH",
						billing_interval_count: 1,
					}),
				);
			};
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: (await newPrice()).id, quantity: 1 }],
				payment_method_id: method.id,
				collection_method: CollectionMethod.SEND_INVOICE,
				cancel_at_period_end: false,
			});
			const dayMs = 24 * 60 * 60 * 1000;
			await kit.pool.query(
				"update subscriptions set status = 'ACTIVE', current_period_start = $2, current_period_end = $3 where id = $1",
				[
					stripPrefix(subscription.id),
					new Date(Date.now() - 15 * dayMs),
					new Date(Date.now() + 15 * dayMs),
				],
			);
			await kit.internalAdapter.createSubscriptionItem(
				subscriptionItemCreateSchema.parse({
					subscription_id: subscription.id,
					price_id: (await newPrice()).id,
					quantity: 1,
					proration_behavior: "ALWAYS_INVOICE",
				}),
			);
			await kit.pool.query(
				"update invoices set status = 'OPEN' where subscription_id = $1 and description = 'Proration adjustment'",
				[stripPrefix(subscription.id)],
			);
			return subscription;
		};

		const prorationIntents = async (subscriptionId: string) => {
			const { rows } = await kit.pool.query<{
				status: string;
				last_error: unknown;
			}>(
				"select pi.status, a.last_error from invoices i join payment_intents pi on pi.id = i.payment_intent_id left join payment_attempts a on a.id = pi.latest_attempt_id where i.subscription_id = $1 and i.description = 'Proration adjustment'",
				[stripPrefix(subscriptionId)],
			);
			return rows;
		};

		it("a proration needs no payment queue before the customer confirms", async () => {
			const subscription = await seedProrationInvoice();
			expect(await prorationIntents(subscription.id)).toMatchObject([
				{ status: PaymentIntentStatus.REQUIRES_CONFIRMATION },
			]);
			const loggedErrors = vi.fn();
			const noop = () => {};
			const context = partialFake<PaymentContext & { requestId: string }>({
				options: { version: "2026-11-26" },
				version: "2026-11-26",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: queues,
				paymentRegistry: settlementRegistry,
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "proration-queue-down-test",
				plugins: [],
				pluginEvents: {},
				logger: { info: noop, warn: noop, error: loggedErrors },
			});

			await startSubscriptionProrationAutoCharge(
				{ context },
				subscription.id,
				new Set([SUBSCRIPTION_PRORATION_UPDATE_PURPOSE]),
			);
			expect(loggedErrors).not.toHaveBeenCalled();
			expect(await prorationIntents(subscription.id)).toMatchObject([
				{ status: PaymentIntentStatus.REQUIRES_CONFIRMATION },
			]);
		});

		it("refuses with the operator PAYMENT_METHOD_INACTIVE while M-PESA is inactive, keeps the proration intent unconfirmed with last_error payment_method_inactive and sends nothing to Daraja", async () => {
			const subscription = await seedProrationInvoice();
			const added = vi.fn();
			const fetchSpy = vi.spyOn(globalThis, "fetch");
			const noop = () => {};
			const context = partialFake<PaymentContext & { requestId: string }>({
				options: { version: "2026-11-26" },
				version: "2026-11-26",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: { payment: { add: added } },
				paymentRegistry: createInactivePaymentRegistry(),
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "proration-inactive-test",
				plugins: [],
				pluginEvents: {},
				logger: { info: noop, warn: noop, error: noop },
			});

			const refusal = await inactiveRefusal(() =>
				startSubscriptionProrationAutoCharge(
					{ context },
					subscription.id,
					new Set([SUBSCRIPTION_PRORATION_UPDATE_PURPOSE]),
				),
			);

			expect(refusal).toEqual({
				status: 400,
				code: "PAYMENT_METHOD_INACTIVE",
				audience: "operator",
			});
			expect(added).not.toHaveBeenCalled();
			expect(fetchSpy).not.toHaveBeenCalled();
			fetchSpy.mockRestore();
			expect(await prorationIntents(subscription.id)).toMatchObject([
				{
					status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
					last_error: {
						type: "invalid_request_error",
						code: "payment_method_inactive",
					},
				},
			]);
		});

		it("stores the proration refusal attempt's payer as the router writes it while a retired M-PESA still holds payments", async () => {
			const subscription = await seedProrationInvoice();
			const registry = createInactivePaymentRegistry();
			registry.registerRetired(settlementRegistry.adapter("daraja"));
			const noop = () => {};
			const context = partialFake<PaymentContext & { requestId: string }>({
				options: { version: "2026-11-26" },
				version: "2026-11-26",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: createInternalAdapter(kit.adapter, {
					instanceSecret: "pg-harness-instance-secret-0123456789abcdef",
					paymentRegistry: () => registry,
				}),
				internalQueues: { payment: { add: vi.fn() } },
				paymentRegistry: registry,
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "proration-retired-test",
				plugins: [],
				pluginEvents: {},
				logger: { info: noop, warn: noop, error: noop },
			});

			const refusal = await inactiveRefusal(() =>
				startSubscriptionProrationAutoCharge(
					{ context },
					subscription.id,
					new Set([SUBSCRIPTION_PRORATION_UPDATE_PURPOSE]),
				),
			);
			const { rows } = await kit.pool.query<{
				status: string;
				sent_at: Date | null;
				provider_reference: string | null;
				next_action: unknown;
				payer_identifier: string | null;
				phone_number: string | null;
			}>(
				"select a.status, a.sent_at, a.provider_reference, a.next_action, a.payer_identifier, c.phone_number from invoices i join payment_intents pi on pi.id = i.payment_intent_id join payment_attempts a on a.id = pi.latest_attempt_id join customers c on c.id = i.customer_id where i.subscription_id = $1 and i.description = 'Proration adjustment'",
				[stripPrefix(subscription.id)],
			);

			expect(await prorationIntents(subscription.id)).toMatchObject([
				{
					status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
					last_error: {
						code: "payment_method_inactive",
						type: "invalid_request_error",
					},
				},
			]);
			expect(rows).toMatchObject([
				{
					status: "FAILED",
					sent_at: null,
					provider_reference: null,
					next_action: null,
				},
			]);
			expect({
				code: refusal?.code,
				attempts: rows.length,
				payer: rows[0]?.payer_identifier,
				matchesCustomerPhone:
					rows[0]?.payer_identifier === rows[0]?.phone_number,
			}).toEqual({
				code: "PAYMENT_METHOD_INACTIVE",
				attempts: 1,
				payer: expect.stringMatching(/^\+2547\d{8}$/),
				matchesCustomerPhone: true,
			});
		});
	},
);
