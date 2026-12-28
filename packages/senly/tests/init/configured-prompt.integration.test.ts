import { setDefaultTimeout } from "bun:test";

import {
	definePaymentProvider,
	type QueryInput,
	type RefundInput,
	type CollectInput,
} from "@senly/provider";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import {
	CollectionMethod,
	Currency,
	CreditNoteOutcome,
	CreditNoteReason,
} from "@senly/shared";
import { Redis } from "ioredis";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

import { portalSummary } from "@/core/customer-portal/actions";
import { addPortalPaymentMethod } from "@/core/customer-portal/payment-method-confirmation";
import { createSenly } from "@/core/init";
import { readCharge } from "@/core/payments/configured-charge";
import { attemptCheckJobId, attemptSendJobId } from "@/core/queue/queues/jobs";
import {
	handleAttemptSend,
	handleAttemptCheck,
} from "@/core/queue/workers/neutral-payment-jobs";
import {
	handleRefundSend,
	handleRefundCheck,
} from "@/core/queue/workers/neutral-refunds";
import { closeRunningSenly } from "@/core/runtime/instance";
import type { SenlyOptions } from "@/core/types/init";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	createTestDatabase,
	integrationUnavailableReason,
	type TestDatabase,
} from "@/test-support/pg-harness";
import {
	createTestRedis,
	redisUnavailableReason,
	type TestRedis,
} from "@/test-support/redis-harness";

const skip = integrationUnavailableReason() ?? redisUnavailableReason();
describe.skipIf(skip !== null)(
	"configured phone prompts outside hosted checkout",
	() => {
		setDefaultTimeout(60000);
		let database: TestDatabase;
		let redis: TestRedis;
		let client: Redis;
		beforeAll(async () => {
			[database, redis] = await Promise.all([
				createTestDatabase(),
				createTestRedis(),
			]);
			client = new Redis({
				host: redis.host,
				port: redis.port,
				lazyConnect: true,
			});
			await client.connect();
		}, 180000);
		afterAll(async () => {
			client?.disconnect();
			await Promise.allSettled([database?.teardown(), redis?.teardown()]);
		});
		beforeEach(async () => {
			await database.reset();
			vi.stubEnv("NODE_ENV", "development");
			vi.stubEnv("SENLY_STUDIO", "1");
			vi.stubEnv(
				"SENLY_SECRET",
				"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a",
			);
		});
		afterEach(async () => {
			await closeRunningSenly();
			vi.unstubAllEnvs();
		});
		let sequence = 0;
		async function setup(refuseFirst = false) {
			const sends: CollectInput[] = [];
			const refunds: RefundInput[] = [];
			const queries: QueryInput[] = [];
			const phone = "+2547" + String(++sequence).padStart(8, "0");
			const wallet = definePaymentProvider({
				id: "phonebank",
				name: "Phone Bank",
				version: 1,
				methods: {
					push: {
						type: "mobile_money",
						name: "Bank prompt",
						network: "phonewallet",
						flow: "PUSH_PROMPT",
						currencies: ["UGX", "KES"],
						confirmationCurrency: "UGX",
						minimumAmount: { UGX: 101 },
						amountStep: { KES: 100, UGX: 50 },
					},
					card: {
						type: "card",
						name: "Card",
						flow: "HOSTED",
						currencies: ["KES"],
						amountStep: { KES: 100 },
					},
				},
				callbacks: { event: { kind: "event", path: "/event", method: "POST" } },
				create() {
					return {
						account: "merchant-account",
						refund: {
							amountStep: { KES: 2 },
							async send(input) {
								refunds.push(input);
								return { kind: "started", providerReference: "return-1" };
							},
							async query({ reference }) {
								return {
									status: "succeeded",
									reference,
									providerReference: "return-1",
									account: "merchant-account",
									money: refunds[0]!.money,
									transactionId: "reversal-1",
									originalTransactionId: "receipt-1",
									occurredAt: new Date(),
								};
							},
						},
						preparePayer: ({ payer }) => ({
							kind: "ready",
							payer: { phone: payer.phone?.slice(1) },
						}),
						collect: {
							async send(input) {
								sends.push(input);
								if (refuseFirst && sends.length === 1)
									return { kind: "refused", providerCode: "declined" };
								return {
									kind: "started",
									providerReference: "payment-1",
									evidence: "private-ticket",
									nextAction: {
										type: "approve_on_phone",
										expiresAt: new Date(Date.now() + 120000),
									},
								};
							},
							async query(input) {
								queries.push(input);
								const send = sends[0]!;
								return {
									status: "succeeded",
									reference: send.reference,
									providerReference: "payment-1",
									account: "merchant-account",
									money: send.money,
									transactionId: "receipt-1",
									occurredAt: new Date(),
									channel: "push",
								};
							},
						},
						callbacks: {
							event: {
								verify: async () => false,
								handle: async () => ({
									eventId: "hint",
									response: new Response(),
									facts: [],
								}),
							},
						},
					};
				},
			});
			const billing = createSenly<SenlyOptions>({
				version: DEFAULT_VERSION,
				baseURL: "https://merchant.example",
				basePath: "/billing",
				trustSocketAddress: true,
				database: () => database.adapter,
				redis: ioRedisAdapter({ client }),
				providers: { shop: wallet() },
				mode: "live",
				telemetry: { enabled: false },
			});
			const ctx = await billing.$context;
			const store = ctx.internalAdapter;
			const customer = await store.createCustomer({
				email: "test@example.com",
				first_name: "Mia",
				phone_number: phone,
			});
			const method = await store.createPaymentMethod({
				customer_id: customer.id,
				payer: { type: "phone", value: phone },
				provider: "shop",
			});
			const deps = {
				context: ctx,
				queues: ctx.internalQueues!,
				internalAdapter: store,
				adapter: ctx.adapter,
				apiVersion: ctx.options.version,
			};
			return {
				billing,
				ctx,
				store,
				customer,
				method,
				sends,
				refunds,
				queries,
				deps,
				phone,
			};
		}

		it("quotes and charges the same provider-declared confirmation currency and valid step", async () => {
			const { ctx, customer } = await setup();
			const portal = {
				sessionId: "session",
				customer,
				expiresAt: 2_000_000_000,
			};
			const summary = await portalSummary({ context: ctx }, portal);
			expect(summary).toMatchObject({
				phone_confirmation: {
					network: "phonewallet",
					label: "Bank prompt",
					currency: "UGX",
					amount: 150,
				},
			});
			const pending = await addPortalPaymentMethod({ context: ctx }, portal, {
				phone_number: "+256772123456",
			});
			expect(pending).toMatchObject({
				status: 202,
				body: { currency: "UGX", amount: 150 },
			});
		});

		it("accepts an international phone on the registered prompt channel", async () => {
			const { billing, customer } = await setup();
			const phone_number = "+256772123456";
			const method = await billing.paymentMethods.create({
				customer_id: customer.id,
				phone_number,
			});
			expect(method.provider).toBe("shop");
			const intent = await billing.paymentIntents.create(
				{
					customer_id: customer.id,
					phone_number,
					amount: 500,
					currency: Currency.UGX,
				},
				{ idempotencyKey: "ugx-payment" },
			);
			const confirmed = await billing.paymentIntents.confirm(
				{ id: intent.id, phone_number },
				{ idempotencyKey: "ugx-confirm" },
			);
			expect(confirmed.latest_attempt?.network).toBe("phonewallet");
		});

		it("offers real prompt capabilities only outside simulated time", async () => {
			const { ctx } = await setup();
			const registry = ctx.paymentRegistry;
			const router = registry.router();
			expect(
				router.options({
					currency: "KES",
					alternateCurrencies: [],
					testClock: true,
				}),
			).toEqual([]);
			expect(router.byNetwork("phonewallet", { testClock: true })).toBeNull();
			expect(registry.has("shop", "clock1")).toBe(false);
			for (const port of ["collect.send", "collect.query", "inbound"] as const)
				expect(registry.assertSupports("shop", port).id).toBe("shop");
		});
		it("allows a fresh prompt after refusal without sending the old charge twice", async () => {
			const { billing, customer, method, deps, store, sends } =
				await setup(true);
			const { id } = await billing.paymentIntents.create(
				{ amount: 24000, currency: Currency.KES, customer_id: customer.id },
				{ idempotencyKey: "intent-create" },
			);
			const confirm = async (key: string) => {
				const intent = await billing.paymentIntents.confirm(
					{ id, payment_method: { id: method.id } },
					{ idempotencyKey: key },
				);
				return {
					attempt_id: intent.latest_attempt!.id,
					explicit_confirmation: true,
				};
			};
			const first = await confirm("confirm-first");
			expect((await handleAttemptSend(first, deps)).status).toBe("refused");
			expect((await store.findPaymentIntentById(id))?.status).toBe(
				"REQUIRES_CONFIRMATION",
			);
			const second = await confirm("confirm-next");
			await handleAttemptSend(first, deps);
			await handleAttemptSend(second, deps);
			expect(sends).toHaveLength(2);
			expect(sends[1]!.reference).not.toBe(sends[0]!.reference);
			expect(sends[1]!.idempotencyKey).not.toBe(sends[0]!.idempotencyKey);
		});
		it.each(["invoice", "invoice with partial refund", "intent"] as const)(
			"settles one %s through the saved provider, even on duplicate delivery",
			async (kind) => {
				const {
					billing,
					ctx,
					store,
					customer,
					method,
					sends,
					refunds,
					queries,
					deps,
					phone,
				} = await setup();
				expect(ctx.paymentRegistry.router().byNetwork("card")).toBeNull();
				const amount = 24000;
				const currency = kind !== "intent" ? Currency.KES : Currency.UGX;
				let id: string;
				let invoiceId: string | undefined;
				if (kind !== "intent") {
					const draft = await store.createInvoice({
						currency,
						customer_id: customer.id,
						collection_method: CollectionMethod.SEND_INVOICE,
						days_until_due: 7,
					});
					await store.createInvoiceItem({
						invoice_id: draft.id,
						description: "Consulting",
						quantity: 1,
						unit_amount: amount,
						currency,
					});
					await store.finalizeInvoice(draft.id);
					const invoice = await billing.invoices.pay(
						{ id: draft.id, payment_method_id: method.id },
						{ idempotencyKey: "invoice-pay" },
					);
					invoiceId = invoice.id;
					id = invoice.payment_intent_id!;
				} else {
					const intent = await billing.paymentIntents.create(
						{ amount, currency, customer_id: customer.id },
						{ idempotencyKey: "create-intent" },
					);
					const confirmed = await billing.paymentIntents.confirm(
						{ id: intent.id, payment_method: { id: method.id } },
						{ idempotencyKey: "confirm-intent" },
					);
					id = confirmed.id;
				}
				const active = await store.findPaymentIntentById(id);
				const attempt = active!.latest_attempt!;
				expect(attempt).toMatchObject({
					network: "phonewallet",
					flow: "PUSH_PROMPT",
				});
				const queued = await deps.queues.payment.getJob(
					attemptSendJobId(attempt.id),
				);
				if (queued?.data.type !== "attempt_send")
					throw new Error("The confirmed prompt has no queued send.");
				const job = queued.data.data;
				expect(job).toMatchObject({
					payment_intent_id: id,
					attempt_id: attempt.id,
					network: attempt.network,
				});
				await Promise.all([
					handleAttemptSend(job, deps),
					handleAttemptSend(job, deps),
				]);
				expect(sends).toHaveLength(1);
				const sent = (await store.findPaymentAttempt(attempt.id))!;
				expect(sends[0]).toMatchObject({
					method: "push",
					money: { currency, amount },
					payer: { phone: phone.slice(1) },
					reference: sent.reference,
					idempotencyKey: attempt.id,
				});
				expect(sent.reference).not.toBe(id);
				expect(JSON.stringify(sent.raw)).not.toContain("private-ticket");
				expect(JSON.stringify(sent.raw)).not.toContain(phone.slice(1));
				expect(readCharge(ctx, sent)).toMatchObject({
					sessionId: null,
					evidence: "private-ticket",
					charge: {
						binding: {
							registration: "shop",
							providerId: "phonebank",
							account: "merchant-account",
						},
					},
				});
				expect(() =>
					readCharge(ctx, { ...sent, network: "unrelated" }),
				).toThrow();
				expect(() =>
					readCharge(ctx, { ...sent, id: "another-attempt" }),
				).toThrow();
				expect(() =>
					readCharge(ctx, { ...sent, account: "another-merchant" }),
				).toThrow();
				const check = await deps.queues.payment.getJob(
					attemptCheckJobId(attempt.id),
				);
				if (check?.data.type !== "attempt_check")
					throw new Error("The sent prompt has no queued check.");
				await handleAttemptCheck(check.data.data, deps);
				await handleAttemptCheck(check.data.data, deps);
				expect(queries).toEqual([
					{
						reference: sent.reference,
						providerReference: "payment-1",
						evidence: ["private-ticket"],
					},
				]);
				expect((await store.findPaymentIntentById(id))?.status).toBe(
					"SUCCEEDED",
				);
				if (invoiceId) {
					expect((await store.findInvoiceById(invoiceId))?.status).toBe("PAID");
					const refundAmount =
						kind === "invoice with partial refund" ? 334 : amount;
					const note = await billing.creditNotes.create(
						{
							invoice_id: invoiceId,
							amount: refundAmount,
							outcome: CreditNoteOutcome.REFUND,
							reason: CreditNoteReason.PRODUCT_UNSATISFACTORY,
						},
						{ idempotencyKey: "credit-note" },
					);
					const refund_id = note.refund_id!;
					await billing.refunds.process({ id: refund_id });
					await handleRefundSend({ refund_id }, deps);
					await handleRefundCheck({ refund_id, attempt: 0 }, deps);
					expect(refunds).toMatchObject([
						{
							originalTransactionId: "receipt-1",
							money: { amount: refundAmount, currency },
						},
					]);
					expect(
						await billing.refunds.retrieve({ id: refund_id }),
					).toMatchObject({ status: "SUCCEEDED", provider: "shop" });
				}
			},
		);
	},
);
