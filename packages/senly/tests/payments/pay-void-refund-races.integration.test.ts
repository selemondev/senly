import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import {
	CollectionMethod,
	Currency,
	InvoiceStatus,
	PaymentIntentStatus,
} from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	finalizeInvoice,
	payInvoice,
	voidInvoice,
} from "@/core/api/routes/invoices/index";
import { confirmPaymentIntent } from "@/core/api/routes/payment-intents/index";
import { createRefund } from "@/core/api/routes/refunds/index";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import type {
	PaymentContext,
	PaymentRequestContext,
} from "@/core/types/context";
import type {
	InternalQueues,
	PaymentJobData,
} from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import type {
	DirectEndpoint,
	DirectEndpointInput,
} from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const paymentRegistry = createTestPaymentRegistry();

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

describe.skipIf(skip !== null)(
	"invoice pay, void and refund requests that arrive together (real PostgreSQL)",
	() => {
		setDefaultTimeout(120_000);
		let kit: TestDatabase;
		let context: PaymentContext;
		let pushes: string[];
		const queuedJobIds = new Set<string>();

		beforeAll(async () => {
			stubDarajaCollectEnv();
			vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "credential");
			kit = await createTestDatabase();
			const queue = { add: async () => ({ id: randomUUID() }) };
			const paymentQueue = {
				add: async (
					_name: string,
					job: PaymentJobData,
					opts: { jobId?: string } = {},
				) => {
					const id = opts.jobId ?? randomUUID();
					if (job.type === "attempt_send" && !queuedJobIds.has(id)) {
						const attempt = await kit.internalAdapter.findPaymentAttempt(
							job.data.attempt_id,
						);
						if (attempt) pushes.push(stripPrefix(attempt.payment_intent_id));
					}
					queuedJobIds.add(id);
					return { id };
				},
			};
			context = partialFake<PaymentRequestContext>({
				options: {
					version: DEFAULT_VERSION,
					redis: {
						get: async () => null,
						consumeAll: async (buckets) =>
							buckets.map(() => ({
								admitted: true,
								count: 0,
								remaining: 1,
								reset: Date.now(),
							})),
					},
				},
				secret: "races-instance-secret-0123456789abcdef",
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: partialFake<InternalQueues>({
					payment: paymentQueue,
					invoice: queue,
					subscription: queue,
					email: queue,
				}),
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "pay-void-races",
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
					logWarning: () => {},
				},
				paymentRegistry,
			});
		}, 120_000);

		afterAll(async () => {
			vi.restoreAllMocks();
			vi.unstubAllEnvs();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			pushes = [];
			queuedJobIds.clear();
		});

		const call = async (
			endpoint: DirectEndpoint,
			input: DirectEndpointInput,
		): Promise<string> => {
			try {
				await endpoint({
					method: "POST",
					context,
					request: new Request("https://merchant.example.com", {
						method: "POST",
						headers: { "idempotency-key": randomUUID() },
					}),
					headers: { "idempotency-key": randomUUID() },
					asResponse: true,
					...input,
				});
				return "ok";
			} catch (error) {
				const cause = error instanceof EndpointError ? error.cause : error;
				if (cause instanceof ApiError) return cause.errorCode;
				return String(cause);
			}
		};

		const seedCustomer = async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `pv-${randomUUID()}@example.com`,
				first_name: "Mwangi",
				phone_number: "+254711000111",
			});
			const method = await kit.internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				payer: { type: "phone", value: "+254711000111" },
				provider: "DARAJA",
			});
			return { customerId: customer.id, methodId: method.id };
		};

		const seedOpenInvoice = async (customerId: string) => {
			const draft = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customerId,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			await kit.internalAdapter.createInvoiceItem({
				invoice_id: draft.id,
				description: "Consulting",
				quantity: 1,
				unit_amount: 30_000,
				currency: Currency.KES,
			});
			const invoiceId = stripPrefix(draft.id);
			expect(
				await call(
					// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
					finalizeInvoice(rateLimiters) as DirectEndpoint,
					{
						params: { id: addPrefix("invoices", invoiceId) },
						body: {},
					},
				),
			).toBe("ok");
			return invoiceId;
		};

		test("pay and void of one open invoice arriving together never leave a prompt open on a voided invoice", async () => {
			const { customerId, methodId } = await seedCustomer();
			const invoiceIds: string[] = [];
			for (let round = 0; round < 10; round += 1) {
				invoiceIds.push(await seedOpenInvoice(customerId));
			}

			const outcomes = await Promise.all(
				invoiceIds.map((invoiceId) =>
					Promise.all([
						call(
							// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
							payInvoice(rateLimiters) as DirectEndpoint,
							{
								params: { id: addPrefix("invoices", invoiceId) },
								body: { payment_method_id: methodId },
							},
						),
						call(
							// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
							voidInvoice(rateLimiters) as DirectEndpoint,
							{
								params: { id: addPrefix("invoices", invoiceId) },
								body: {},
							},
						),
					]),
				),
			);

			const { rows } = await kit.pool.query<{
				intent: string;
				intent_status: string;
				invoice_status: string;
			}>(
				`select p.id as intent, p.status as intent_status, i.status as invoice_status
				   from payment_intents p join invoices i on i.id = p.invoice_id`,
			);
			const openOnVoided = rows.filter(
				(row) =>
					row.invoice_status === InvoiceStatus.VOID &&
					(row.intent_status === PaymentIntentStatus.PROCESSING ||
						pushes.includes(row.intent)),
			);
			expect(outcomes.flat().filter((o) => o.startsWith("Error"))).toEqual([]);
			expect(openOnVoided).toEqual([]);
		});

		test("a pay request whose invoice is voided between creating and confirming its payment intent is refused as voided", async () => {
			const { customerId, methodId } = await seedCustomer();
			const invoiceId = await seedOpenInvoice(customerId);
			let voided = false;
			const voidingAdapter = {
				...kit.internalAdapter,
				lockInvoice: async (id: string) => {
					if (!voided) {
						voided = true;
						await kit.pool.query(
							"update payment_intents set status = 'CANCELED', canceled_at = now() where invoice_id = $1 and status = 'REQUIRES_CONFIRMATION'",
							[invoiceId],
						);
						await kit.pool.query(
							"update invoices set status = 'VOID', voided_at = now() where id = $1",
							[invoiceId],
						);
					}
					return kit.internalAdapter.lockInvoice(id);
				},
			};

			const outcome = await call(
				// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
				payInvoice(rateLimiters) as DirectEndpoint,
				{
					params: { id: addPrefix("invoices", invoiceId) },
					body: { payment_method_id: methodId },
					context: { ...context, internalAdapter: voidingAdapter },
				},
			);

			expect({ voided, outcome, pushes }).toEqual({
				voided: true,
				outcome: "INVOICE_ALREADY_VOIDED",
				pushes: [],
			});
		});

		test("two confirms of one payment intent sent together push one STK prompt", async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `confirm-race-${randomUUID()}@example.com`,
				first_name: "Kamau",
				phone_number: "+254700000088",
			});
			const intents = await Promise.all(
				Array.from({ length: 6 }, () =>
					kit.internalAdapter.createPaymentIntent({
						amount: 1_000,
						currency: Currency.KES,
						phone_number: "+254700000088",
						customer_id: customer.id,
						provider: "DARAJA",
					}),
				),
			);

			const outcomes = await Promise.all(
				intents.map((intent) =>
					Promise.all(
						[0, 1].map(() =>
							call(
								// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
								confirmPaymentIntent(rateLimiters) as DirectEndpoint,
								{
									params: { id: intent.id },
									body: {},
									query: {},
								},
							),
						),
					),
				),
			);

			expect(outcomes.flat().filter((o) => o.startsWith("Error"))).toEqual([]);
			expect(outcomes.flat().filter((o) => o === "ok")).toHaveLength(6);
			expect([...pushes].sort()).toEqual(
				intents.map((intent) => stripPrefix(intent.id)).sort(),
			);
		});

		test("two full refunds of one payment requested together create one refund", async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `refund-race-${randomUUID()}@example.com`,
				first_name: "Akinyi",
				phone_number: "+254700000077",
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 10_000,
				currency: Currency.KES,
				phone_number: "+254700000077",
				customer_id: customer.id,
				provider: "DARAJA",
			});
			await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{
					status: PaymentIntentStatus.SUCCEEDED,
					provider_transaction_id: `MPESA_${randomUUID().slice(0, 8)}`,
					completed_at: new Date(),
				},
			);

			const outcomes = await Promise.all(
				Array.from({ length: 4 }, () =>
					call(
						// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
						createRefund(rateLimiters) as DirectEndpoint,
						{
							body: { payment_intent_id: intent.id },
						},
					),
				),
			);

			const { rows } = await kit.pool.query<{ amount: number }>(
				"select amount from refunds where payment_intent_id = $1",
				[stripPrefix(intent.id)],
			);
			expect(outcomes.filter((o) => o.startsWith("Error"))).toEqual([]);
			expect(outcomes.filter((o) => o === "ok")).toHaveLength(1);
			expect(rows).toEqual([{ amount: 10_000 }]);
		});
	},
);
