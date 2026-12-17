import { once } from "node:events";
import { createServer } from "node:net";

import { ApiError } from "@senly/errors";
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
import {
	createInactiveDarajaAdapter,
	DARAJA_PROVIDER_ID,
} from "@/core/providers/daraja";
import { createQueues } from "@/core/queue/queues/queue.config";
import {
	priceCreateSchema,
	productCreateRequestSchema,
	subscriptionItemCreateSchema,
} from "@/core/schemas";
import { SUBSCRIPTION_PRORATION_UPDATE_PURPOSE } from "@/core/subscriptions/proration";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import {
	createInactivePaymentRegistry,
	inactiveRefusal,
} from "@/test-support/inactive-payment-registry";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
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

describe.skipIf(integrationUnavailableReason() !== null)(
	"proration auto-charge with the payment queue unreachable (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let queues: InternalQueues;
		let port: number;
		const queueErrors: Error[] = [];

		beforeAll(async () => {
			kit = await createTestDatabase();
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
				provider: "DARAJA",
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
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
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

		it("answers 503 PAYMENT_INITIATION_FAILED with a fixed message and logs the Redis error", async () => {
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
				paymentRegistry: createTestPaymentRegistry(),
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "proration-queue-down-test",
				plugins: [],
				pluginEvents: {},
				logger: { info: noop, warn: noop, error: loggedErrors },
			});

			let thrown: ApiError | null = null;
			try {
				await startSubscriptionProrationAutoCharge(
					{ context },
					subscription.id,
					new Set([SUBSCRIPTION_PRORATION_UPDATE_PURPOSE]),
				);
			} catch (error) {
				if (error instanceof ApiError) {
					thrown = error;
				} else {
					throw error;
				}
			}

			expect(thrown).toBeInstanceOf(ApiError);
			if (!thrown) throw new Error("expected ApiError");
			expect(Number(thrown.statusCode)).toBe(503);
			expect(thrown.errorCode).toBe("PAYMENT_INITIATION_FAILED");
			expect(thrown.message).toBe("The payment prompt could not be queued.");
			expect(JSON.stringify(thrown)).not.toContain(String(port));

			expect(loggedErrors).toHaveBeenCalledTimes(1);
			const [logged, fields] = loggedErrors.mock.calls[0] ?? [];
			expect(logged).toBeInstanceOf(Error);
			if (!(logged instanceof Error)) throw new Error("expected logged Error");
			expect(logged.message).toContain(`127.0.0.1:${port}`);
			expect(fields).toMatchObject({
				details: { operation: "subscription_proration_auto_charge" },
			});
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
			registry.registerRetired(
				createInactiveDarajaAdapter(() =>
					registry.refusal(DARAJA_PROVIDER_ID, "operator"),
				),
			);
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
				payer_identifier: string | null;
				phone_number: string | null;
			}>(
				"select a.payer_identifier, c.phone_number from invoices i join payment_intents pi on pi.id = i.payment_intent_id join payment_attempts a on a.id = pi.latest_attempt_id join customers c on c.id = i.customer_id where i.subscription_id = $1 and i.description = 'Proration adjustment'",
				[stripPrefix(subscription.id)],
			);

			expect({
				code: refusal?.code,
				attempts: rows.length,
				payer: rows[0]?.payer_identifier,
				isCustomerPhoneWithoutPlus:
					`+${rows[0]?.payer_identifier}` === rows[0]?.phone_number,
			}).toEqual({
				code: "PAYMENT_METHOD_INACTIVE",
				attempts: 1,
				payer: expect.stringMatching(/^2547\d{8}$/),
				isCustomerPhoneWithoutPlus: true,
			});
		});

		it("keeps an intent PROCESSING when a worker claimed its prompt before the enqueue call failed", async () => {
			const subscription = await seedProrationInvoice();
			const noop = () => {};
			const claimedThenTimedOut = {
				payment: {
					add: async (
						_name: string,
						job: {
							data: { payment_intent_id: string; attempt_id: string };
						},
					) => {
						await kit.internalAdapter.claimPaymentInitiationAttempt(
							job.data.payment_intent_id,
							job.data.attempt_id,
						);
						throw new Error("Command timed out");
					},
				},
			};
			const context = partialFake<PaymentContext & { requestId: string }>({
				options: { version: "2026-11-26" },
				version: "2026-11-26",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: claimedThenTimedOut,
				paymentRegistry: createTestPaymentRegistry(),
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "proration-claimed-prompt-test",
				plugins: [],
				pluginEvents: {},
				logger: { info: noop, warn: noop, error: noop },
			});

			let thrown: ApiError | null = null;
			try {
				await startSubscriptionProrationAutoCharge(
					{ context },
					subscription.id,
					new Set([SUBSCRIPTION_PRORATION_UPDATE_PURPOSE]),
				);
			} catch (error) {
				if (error instanceof ApiError) {
					thrown = error;
				} else {
					throw error;
				}
			}

			expect({
				code: thrown?.errorCode,
				intents: await prorationIntents(subscription.id),
			}).toMatchObject({
				code: "PAYMENT_INITIATION_FAILED",
				intents: [{ status: PaymentIntentStatus.PROCESSING }],
			});
		});
	},
);
