import { ApiError, EndpointError } from "@senly/errors";
import { CollectionMethod, Currency, PaymentIntentStatus } from "@senly/shared";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { payInvoice } from "@/core/api/routes/invoices/index";
import { confirmPaymentIntent } from "@/core/api/routes/payment-intents/index";
import { realClock } from "@/core/context/clock";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters, RedisClient } from "@/core/types/redis";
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

const skip = integrationUnavailableReason();

const PAST_THE_FIVE_MINUTE_LOCK_MS = 6 * 60 * 1000;

const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

interface Outcome {
	ok: boolean;
	status: number;
	code: string | null;
	id: string | null;
}

interface QueuedJob {
	type: string;
}

interface QueueOptions {
	jobId?: string;
}

interface Deferred {
	promise: Promise<void>;
	resolve: () => void;
}

const deferred = (): Deferred => Promise.withResolvers<void>();

// STRUCTURAL: accepts any route endpoint and invokes it through DirectEndpoint with asResponse.
const invoke = async (
	endpoint: unknown,
	input: DirectEndpointInput,
	key: string,
): Promise<Outcome> => {
	try {
		// SAFETY: every route endpoint is callable with the direct-call input and answers with a Response under `asResponse`.
		const response = (await (endpoint as DirectEndpoint)({
			...input,
			request: new Request("https://merchant.example.com", {
				method: "POST",
				headers: { "idempotency-key": key },
			}),
			asResponse: true,
		})) as Response;
		// SAFETY: success bodies carry `id` and error bodies carry `error.code` or `code`.
		const body = (await response.json()) as {
			id?: string;
			code?: string;
			error?: { code?: string };
		};
		return {
			ok: response.ok,
			status: response.status,
			code: response.ok ? null : (body.error?.code ?? body.code ?? null),
			id: response.ok ? (body.id ?? null) : null,
		};
	} catch (error) {
		const cause = error instanceof EndpointError ? error.cause : error;
		if (cause instanceof ApiError) {
			return {
				ok: false,
				status: Number(cause.statusCode),
				code: cause.errorCode,
				id: null,
			};
		}
		throw error;
	}
};

describe.skipIf(skip !== null)(
	"a stalled request that lost its idempotency lock never sends an STK prompt (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;
		let clockOffsetMs = 0;
		let allowanceGate: Deferred | null = null;
		let allowanceReached: Deferred | null = null;
		let lockCheckGate: Deferred | null = null;
		let lockCheckReached: Deferred | null = null;
		let prompts: string[] = [];

		beforeAll(async () => {
			const registry = createTestPaymentRegistry();
			kit = await createTestDatabase(undefined, () => registry);
			const base = kit.internalAdapter;
			const gated: typeof base = {
				...base,
				updateIdempotencyRecordIfCurrent: async (...args) => {
					if (lockCheckGate) {
						const gate = lockCheckGate;
						lockCheckGate = null;
						lockCheckReached?.resolve();
						await gate.promise;
					}
					return base.updateIdempotencyRecordIfCurrent(...args);
				},
			};
			context = partialFake<PaymentContext & { requestId: string }>({
				options: partialFake<PaymentContext["options"]>({
					version: "2026-11-26",
					redis: partialFake<RedisClient>({
						consumeAll: async (limits) => {
							if (allowanceGate) {
								const gate = allowanceGate;
								allowanceGate = null;
								allowanceReached?.resolve();
								await gate.promise;
							}
							return limits.map(() => ({
								admitted: true,
								count: 0,
								remaining: 1,
								reset: 0,
							}));
						},
					}),
				}),
				version: "2026-11-26",
				appName: "test",
				secret: "test-instance-secret-0123456789abcdef",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: gated,
				paymentRegistry: registry,
				internalQueues: partialFake<PaymentContext["internalQueues"]>({
					payment: {
						add: async (name: string, _job: QueuedJob, opts?: QueueOptions) => {
							prompts.push(opts?.jobId ?? name);
							return { id: opts?.jobId ?? name };
						},
					},
				}),
				runtimeEvents: {
					emit: <T extends { type: string }>(value: T) => value,
				},
				requestId: "stale-owner-initiation-test",
				plugins: [],
				pluginEvents: {},
				logger: partialFake<PaymentContext["logger"]>({
					info: () => {},
					warn: () => {},
					error: () => {},
				}),
			});
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		}, 60_000);

		beforeEach(async () => {
			await kit.reset();
			clockOffsetMs = 0;
			allowanceGate = null;
			allowanceReached = null;
			lockCheckGate = null;
			lockCheckReached = null;
			prompts = [];
			const real = realClock.now;
			vi.spyOn(realClock, "now").mockImplementation(
				() => new Date(real().getTime() + clockOffsetMs),
			);
		});

		afterEach(() => {
			vi.mocked(realClock.now).mockRestore();
		});

		const seedOpenInvoice = async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: "stale-owner@example.com",
				first_name: "Achieng",
				phone_number: "+254700000001",
			});
			const method = await kit.internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				payer: { type: "phone", value: "+254711111111" },
				provider: "daraja",
			});
			const draft = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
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
			const invoice = (await kit.internalAdapter.finalizeInvoice(draft.id))!;
			return { method, invoice };
		};

		const sendInvoicePay = (
			invoiceId: string,
			paymentMethodId: string,
			key: string,
		) =>
			invoke(
				payInvoice(rateLimiters),
				{
					params: { id: invoiceId },
					body: { payment_method_id: paymentMethodId },
					context,
				},
				key,
			);

		test("POST /invoices/:id/pay sends one prompt when the first request stalls past the lock, loses it to a second request and resumes after that prompt failed", async () => {
			const { method, invoice } = await seedOpenInvoice();
			const key = "stalled-before-prompt";
			allowanceGate = deferred();
			allowanceReached = deferred();
			const gate = allowanceGate;

			const first = sendInvoicePay(invoice.id, method.id, key);
			await Promise.race([
				allowanceReached.promise,
				first.then((outcome) => {
					throw new Error(`finished early: ${outcome.status} ${outcome.code}`);
				}),
			]);
			clockOffsetMs = PAST_THE_FIVE_MINUTE_LOCK_MS;

			const second = await sendInvoicePay(invoice.id, method.id, key);
			expect(second).toMatchObject({ ok: true, status: 200 });
			const [sentIntent] =
				await kit.internalAdapter.findPaymentIntentsByInvoice(invoice.id);
			await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
				sentIntent!.id,
				[PaymentIntentStatus.PROCESSING],
				{ status: PaymentIntentStatus.FAILED },
			);

			gate.resolve();
			const firstOutcome = await first;
			const replay = await sendInvoicePay(invoice.id, method.id, key);

			expect(prompts).toHaveLength(1);
			expect(firstOutcome).toMatchObject({
				ok: false,
				status: 409,
				code: "IDEMPOTENCY_OWNERSHIP_LOST",
			});
			expect(replay).toEqual(second);
		}, 60_000);

		test("POST /invoices/:id/pay sends no prompt from a first request that stalls after confirming the intent once a second request was refused and released the key", async () => {
			const { method, invoice } = await seedOpenInvoice();
			const key = "stalled-before-enqueue";
			lockCheckGate = deferred();
			lockCheckReached = deferred();
			const gate = lockCheckGate;

			const first = sendInvoicePay(invoice.id, method.id, key);
			await Promise.race([
				lockCheckReached.promise,
				first.then((outcome) => {
					throw new Error(`finished early: ${outcome.status} ${outcome.code}`);
				}),
			]);
			clockOffsetMs = PAST_THE_FIVE_MINUTE_LOCK_MS;

			const second = await sendInvoicePay(invoice.id, method.id, key);
			gate.resolve();
			const firstOutcome = await first;
			const [intent] = await kit.internalAdapter.findPaymentIntentsByInvoice(
				invoice.id,
			);
			const attempts = await kit.internalAdapter.listPaymentAttemptsForIntent(
				intent!.id,
			);

			expect(second).toMatchObject({
				ok: false,
				status: 409,
				code: "PAYMENT_INTENT_ALREADY_PROCESSING",
			});
			expect(prompts).toHaveLength(0);
			expect(firstOutcome).toMatchObject({
				ok: false,
				status: 409,
				code: "IDEMPOTENCY_OWNERSHIP_LOST",
			});
			expect(intent!.status).toBe(PaymentIntentStatus.REQUIRES_CONFIRMATION);
			expect(attempts.map((attempt) => attempt.status)).toEqual(["FAILED"]);
		}, 60_000);
		test("POST /payment_intents/:id/confirm sends no prompt from a first request that stalls before confirming and loses the key to a second request", async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: "stale-owner-confirm@example.com",
				first_name: "Achieng",
				phone_number: "+254700000002",
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 30_000,
				currency: Currency.KES,
				phone_number: "+254711111111",
				customer_id: customer.id,
				provider: "daraja",
			});
			const key = "stalled-confirm";
			const confirm = () =>
				invoke(
					confirmPaymentIntent(rateLimiters),
					{ params: { id: intent.id }, query: {}, body: {}, context },
					key,
				);
			allowanceGate = deferred();
			allowanceReached = deferred();
			const gate = allowanceGate;

			const first = confirm();
			await Promise.race([
				allowanceReached.promise,
				first.then((outcome) => {
					throw new Error(`finished early: ${outcome.status} ${outcome.code}`);
				}),
			]);
			clockOffsetMs = PAST_THE_FIVE_MINUTE_LOCK_MS;

			const second = await confirm();
			expect(second).toMatchObject({ ok: true, status: 200 });
			await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[PaymentIntentStatus.PROCESSING],
				{ status: PaymentIntentStatus.REQUIRES_CONFIRMATION },
			);

			gate.resolve();
			const firstOutcome = await first;
			const replay = await confirm();
			const live = await kit.internalAdapter.findPaymentIntentById(intent.id);

			expect(prompts).toHaveLength(1);
			expect(firstOutcome).toMatchObject({
				ok: false,
				status: 409,
				code: "IDEMPOTENCY_OWNERSHIP_LOST",
			});
			expect(replay).toEqual(second);
			expect(live?.status).toBe(PaymentIntentStatus.REQUIRES_CONFIRMATION);
		}, 60_000);
	},
);
