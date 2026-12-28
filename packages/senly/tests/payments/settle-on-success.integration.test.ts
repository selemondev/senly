import { randomUUID } from "node:crypto";

import { evm } from "@senly/provider/evm";
import {
	CollectionMethod,
	Currency,
	EventsEnum,
	InvoiceStatus,
	PaymentIntentStatus,
	RefundStatus,
} from "@senly/shared";
import type { Job } from "bullmq";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { payInvoice } from "@/core/api/routes/invoices/index";
import { queueAfterTransactionHook } from "@/core/context";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { createQueues } from "@/core/queue/queues/queue.config";
import { handleInvoiceAutoCharge } from "@/core/queue/workers/invoices";
import { handleReceiptVerify } from "@/core/queue/workers/neutral-receipts";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type {
	InternalQueues,
	InvoiceJobData,
	PaymentCallbackJobData,
} from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { createSettlementFixture } from "@/test-support/configured-settlement";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import { integrationUnavailableReason } from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";
import {
	ASSET,
	NETWORK,
	PAYER,
	PROVIDER,
	RECEIVING,
	START,
	lateTransferAdapter,
	randomHash,
} from "@/test-support/x402-late-transfer";

const {
	createSettlementDatabase,
	settlementRegistry,
	settleConfiguredPrompt,
	initiateConfiguredPrompt,
} = await createSettlementFixture("wallet", { evm: evm() });
const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

describe.skipIf(skip !== null)(
	"invoice settlement, refunds and retries (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let context: PaymentContext;
		let transferRegistry: ProviderRegistry | undefined;

		beforeAll(async () => {
			const secret = randomUUID();
			kit = await createSettlementDatabase(() => context, secret);
			redis = await createTestRedis();
			queues = createQueues({
				connection: redis.connection,
				prefix: `test-settle-${Math.trunc(process.hrtime()[1]).toString(36)}`,
			});
			context = partialFake<PaymentContext>({
				options: partialFake<PaymentContext["options"]>({
					version: DEFAULT_VERSION,
				}),
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				secret,
				paymentRegistry: settlementRegistry,
				internalQueues: queues,
				runtimeEvents: { emit: <T>(value: T) => value },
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
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			transferRegistry?.shutdown();
			await redis?.teardown();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			await queues.payment.obliterate({ force: true });
			await queues.invoice.obliterate({ force: true });
		});

		let seq = 0;
		const seedCustomer = async () => {
			seq += 1;
			return kit.internalAdapter.createCustomer({
				email: `settle-${Date.now()}-${seq}@example.com`,
				first_name: "Wanjiru",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
		};

		const seedOpenInvoice = async (
			customerId: string,
			total: number,
			currency: Currency = Currency.KES,
		) => {
			const invoice = await kit.internalAdapter.createInvoice({
				currency,
				customer_id: customerId,
				collection_method: CollectionMethod.SEND_INVOICE,
			});
			await kit.pool.query(
				`update invoices
				   set status = 'OPEN', subtotal = $1, total = $1, amount_due = $1,
				        vat_basis = 'cash', finalized_at = now(), updated_at = now(),
				       number = 'INV-' || upper(right(replace(id::text, '-', ''), 12))
				 where id = $2`,
				[total, stripPrefix(invoice.id)],
			);
			return stripPrefix(invoice.id);
		};

		const seedIntent = async (
			customer: { id: string; phone_number?: string | null },
			invoiceId: string | undefined,
			amount: number,
			status: PaymentIntentStatus.PROCESSING | PaymentIntentStatus.SUCCEEDED,
			currency: Currency = Currency.KES,
		) => {
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount,
				currency,
				phone_number: customer.phone_number ?? "+254700000000",
				customer_id: customer.id,
				provider: currency === Currency.USD ? PROVIDER : "wallet",
				invoice_id: invoiceId,
			});
			await kit.pool.query(
				"update payment_intents set status = $2, completed_at = $3 where id = $1",
				[
					stripPrefix(intent.id),
					status,
					status === PaymentIntentStatus.SUCCEEDED ? new Date() : null,
				],
			);
			if (invoiceId)
				await kit.pool.query(
					"update invoices set payment_intent_id = $2 where id = $1",
					[invoiceId, stripPrefix(intent.id)],
				);
			return stripPrefix(intent.id);
		};

		const success = (
			intentId: string,
			amount: number,
		): PaymentCallbackJobData => ({
			provider: "wallet",
			provider_account_id: "600000",
			payment_intent_id: intentId,
			provider_transaction_id: `ws_CO_${intentId}`,
			provider_event_id: `EVT_${intentId}`,
			provider_event_payload_hash: `hash_${intentId}`,
			result_code: 0,
			result_description: "The service request is processed successfully.",
			amount,
		});

		const callback = (
			data: PaymentCallbackJobData,
			internalAdapter: InternalAdapter = kit.internalAdapter,
		) => settleConfiguredPrompt({ ...context, internalAdapter }, data);

		const invoiceRow = async (invoiceId: string) => {
			const { rows } = await kit.pool.query<{
				status: string;
				amount_paid: string;
				amount_due: string;
				payment_intent_id: string | null;
			}>(
				"select status, amount_paid, amount_due, payment_intent_id from invoices where id = $1",
				[invoiceId],
			);
			const row = rows[0];
			return (
				row && {
					...row,
					amount_paid: Number(row.amount_paid),
					amount_due: Number(row.amount_due),
				}
			);
		};

		const intentStatus = async (intentId: string) =>
			(await kit.internalAdapter.findPaymentIntentById(intentId))?.status;

		const ledgerRows = async (intentId: string) => {
			const { rows } = await kit.pool.query<{ n: number }>(
				"select count(*)::int as n from ledger_entries where source_type = 'payment_intent' and source_id = $1",
				[intentId],
			);
			return rows[0]?.n ?? 0;
		};

		const refundsFor = async (intentId: string) => {
			const { rows } = await kit.pool.query<{
				id: string;
				amount: number;
				status: string;
			}>(
				"select id, amount, status from refunds where payment_intent_id = $1",
				[intentId],
			);
			return rows;
		};

		const refundInitiationJobs = async (refundId: string) =>
			(
				await queues.payment.getJobs(["waiting", "delayed", "prioritized"])
			).filter(
				(job) =>
					job.data.type === "refund_send" &&
					stripPrefix(job.data.data.refund_id) === refundId,
			);

		const eventCount = async (type: string, objectId: string) => {
			const { rows } = await kit.pool.query<{ n: number }>(
				"select count(*)::int as n from events where type = $1 and object_id = $2",
				[type, objectId],
			);
			return rows[0]?.n ?? 0;
		};

		const intentsForInvoice = async (invoiceId: string) => {
			const { rows } = await kit.pool.query<{ status: string }>(
				"select status from payment_intents where invoice_id = $1 order by created_at",
				[invoiceId],
			);
			return rows.map((row) => row.status);
		};

		test("a verified receipt after a failed intent is recorded once without charging the invoice", async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedOpenInvoice(customer.id, 3000);
			const intentId = await seedIntent(
				customer,
				invoiceId,
				3000,
				PaymentIntentStatus.PROCESSING,
			);
			const payment = success(intentId, 3000);
			const { request } = await initiateConfiguredPrompt(context, payment);
			await kit.internalAdapter.updatePaymentAttemptStatusIfCurrent(
				request.attempt_id,
				["PENDING"],
				{ status: "FAILED" },
			);
			await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
				intentId,
				[PaymentIntentStatus.PROCESSING],
				{ status: PaymentIntentStatus.FAILED },
			);
			await callback(payment);
			await callback(payment);
			expect(await intentStatus(intentId)).toBe(PaymentIntentStatus.FAILED);
			expect(await ledgerRows(intentId)).toBe(0);
			expect((await invoiceRow(invoiceId))?.status).toBe(InvoiceStatus.OPEN);
			expect(
				(
					await kit.pool.query(
						"select status, amount, currency from payment_receipts where payment_intent_id=$1",
						[intentId],
					)
				).rows,
			).toEqual([{ status: "NEEDS_REVIEW", amount: 3000, currency: "KES" }]);
			expect(
				(
					await kit.pool.query(
						"select status from provider_event_records where payment_intent_id=$1 and event_type='provider.payment'",
						[intentId],
					)
				).rows,
			).toEqual([{ status: "processed" }]);
		});

		test("a live prompt paid after invoice void starts one full refund across callback replays", async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedOpenInvoice(customer.id, 3000);
			const intentId = await seedIntent(
				customer,
				invoiceId,
				3000,
				PaymentIntentStatus.PROCESSING,
			);
			await initiateConfiguredPrompt(context, success(intentId, 3000));
			await kit.pool.query(
				"update invoices set status = 'VOID', voided_at = now() where id = $1",
				[invoiceId],
			);

			await callback(success(intentId, 3000));

			expect(await intentStatus(intentId)).toBe(PaymentIntentStatus.SUCCEEDED);
			expect(await ledgerRows(intentId)).toBeGreaterThan(0);
			expect((await invoiceRow(invoiceId))?.status).toBe(InvoiceStatus.VOID);
			const refunds = await refundsFor(intentId);
			expect(refunds).toMatchObject([
				{ amount: 3000, status: RefundStatus.PROCESSING },
			]);
			const refundId = refunds[0]!.id;
			await callback({
				...success(intentId, 3000),
				provider_event_id: "replayed-event",
			});
			expect(await refundsFor(intentId)).toHaveLength(1);
			expect(await refundInitiationJobs(refundId)).toHaveLength(1);
			expect(await eventCount("refund.created", refundId)).toBe(1);
		});

		test("a live prompt paid after a separate payment settled the invoice starts one full refund", async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedOpenInvoice(customer.id, 3000);
			const lateId = await seedIntent(
				customer,
				invoiceId,
				3000,
				PaymentIntentStatus.PROCESSING,
			);
			await initiateConfiguredPrompt(context, success(lateId, 3000));
			const winnerId = await seedIntent(
				customer,
				undefined,
				3000,
				PaymentIntentStatus.PROCESSING,
			);
			await callback(success(winnerId, 3000));
			expect(await intentStatus(winnerId)).toBe(PaymentIntentStatus.SUCCEEDED);
			await kit.internalAdapter.payInvoiceIfCurrent(
				invoiceId,
				[InvoiceStatus.OPEN],
				{ payment_intent_id: winnerId, amount_paid: 3000 },
			);
			expect(await invoiceRow(invoiceId)).toMatchObject({
				status: InvoiceStatus.PAID,
				payment_intent_id: winnerId,
			});

			await callback(success(lateId, 3000));

			expect(await intentStatus(lateId)).toBe(PaymentIntentStatus.SUCCEEDED);
			expect(await ledgerRows(lateId)).toBeGreaterThan(0);
			expect(await invoiceRow(invoiceId)).toMatchObject({
				status: InvoiceStatus.PAID,
				amount_paid: 3000,
				payment_intent_id: winnerId,
			});
			const refunds = await refundsFor(lateId);
			expect(refunds).toMatchObject([
				{ amount: 3000, status: RefundStatus.PROCESSING },
			]);
			expect(await refundInitiationJobs(refunds[0]!.id)).toHaveLength(1);
			expect(await refundsFor(winnerId)).toEqual([]);
		});

		test("a success callback settles an invoice the dunning sweep marked uncollectible", async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedOpenInvoice(customer.id, 40000);
			const intentId = await seedIntent(
				customer,
				invoiceId,
				40000,
				PaymentIntentStatus.PROCESSING,
			);
			await kit.pool.query(
				"update invoices set status = 'UNCOLLECTIBLE' where id = $1",
				[invoiceId],
			);

			await callback(success(intentId, 40000));

			expect(await invoiceRow(invoiceId)).toMatchObject({
				status: InvoiceStatus.PAID,
				amount_paid: 40000,
				amount_due: 0,
			});
			expect(await eventCount("invoice.paid", invoiceId)).toBe(1);
		});

		const walletInvoice = async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedOpenInvoice(customer.id, 3000);
			const intentId = await seedIntent(
				customer,
				invoiceId,
				3000,
				PaymentIntentStatus.PROCESSING,
			);
			const payment = success(intentId, 3000);
			const delivery = async () =>
				(
					await kit.pool.query(
						"select status, payment_intent_id from provider_event_records where event_type like 'provider.callback.%'",
					)
				).rows;
			const expectSettledOnce = async () => {
				expect(await intentStatus(intentId)).toBe(
					PaymentIntentStatus.SUCCEEDED,
				);
				expect(await invoiceRow(invoiceId)).toMatchObject({
					status: InvoiceStatus.PAID,
					amount_paid: 3000,
					amount_due: 0,
				});
				expect(await eventCount("invoice.paid", invoiceId)).toBe(1);
				expect(await eventCount("payment_intent.succeeded", intentId)).toBe(1);
				expect(await ledgerRows(intentId)).toBe(2);
				expect(await delivery()).toEqual([
					{ status: "processed", payment_intent_id: intentId },
				]);
				expect(
					(
						await kit.pool.query(
							"select status, amount, currency from payment_receipts where payment_intent_id=$1",
							[intentId],
						)
					).rows,
				).toEqual([{ status: "SETTLED", amount: 3000, currency: "KES" }]);
			};
			return { invoiceId, intentId, payment, delivery, expectSettledOnce };
		};

		test("a failed callback update rolls back the invoice, receipt and ledger until retry", async () => {
			const { invoiceId, intentId, payment, delivery, expectSettledOnce } =
				await walletInvoice();
			await expect(
				callback(payment, {
					...kit.internalAdapter,
					updateProviderEventRecord: async () => {
						throw new Error("callback write failed");
					},
				}),
			).rejects.toThrow("callback write failed");
			expect(await delivery()).toEqual([
				{ status: "processing", payment_intent_id: null },
			]);
			expect(await intentStatus(intentId)).toBe(PaymentIntentStatus.PROCESSING);
			expect(await invoiceRow(invoiceId)).toMatchObject({
				status: InvoiceStatus.OPEN,
				amount_paid: 0,
				amount_due: 3000,
			});
			expect(await ledgerRows(intentId)).toBe(0);
			expect(await eventCount("invoice.paid", invoiceId)).toBe(0);
			expect(
				(
					await kit.pool.query(
						"select id from payment_receipts where payment_intent_id=$1",
						[intentId],
					)
				).rows,
			).toEqual([]);
			await callback(payment);
			await callback(payment);
			await expectSettledOnce();
		});

		test("a crash after capture leaves the invoice paid and its callback complete", async () => {
			const { payment, expectSettledOnce } = await walletInvoice();
			await expect(
				callback(payment, {
					...kit.internalAdapter,
					createEvent: async (event) => {
						const saved = await kit.internalAdapter.createEvent(event);
						if (event.type === EventsEnum.INVOICE_PAID) {
							await queueAfterTransactionHook(async () => {
								throw new Error("worker crashed after commit");
							});
						}
						return saved;
					},
				}),
			).rejects.toThrow("worker crashed after commit");
			await expectSettledOnce();
			await callback(payment);
			await expectSettledOnce();
		});

		test("replay repairs a saved callback left processing on an already settled invoice", async () => {
			const { payment, delivery, expectSettledOnce } = await walletInvoice();
			await callback(payment);
			await kit.pool.query(
				"update provider_event_records set status='processing', payment_intent_id=null, processed_at=null where event_type like 'provider.callback.%'",
			);
			expect(await delivery()).toEqual([
				{ status: "processing", payment_intent_id: null },
			]);
			await callback(payment);
			await expectSettledOnce();
		});

		test.each(["PUSH_PROMPT", "PAYER_TRANSFER"] as const)(
			"%s rolls back a failed capture and settles exactly once on retry",
			async (flow) => {
				const transfer = flow === "PAYER_TRANSFER";
				const amount = 100;
				const currency = transfer ? Currency.USD : Currency.KES;
				const transaction = transfer ? randomHash() : "RCPT_RETRY";
				const matchKey = "settlement-retry";

				const customer = await seedCustomer();
				const invoiceId = await seedOpenInvoice(customer.id, amount, currency);
				const intentId = await seedIntent(
					customer,
					invoiceId,
					amount,
					PaymentIntentStatus.PROCESSING,
					currency,
				);
				const payment = {
					...success(intentId, amount),
					provider_receipt_number: transaction,
				};
				const prepare = async () => {
					if (!transfer) {
						const { request } = await initiateConfiguredPrompt(
							context,
							payment,
						);
						return {
							id: request.attempt_id,
							verify: (internal: InternalAdapter) =>
								callback(payment, internal),
						};
					}
					const assetAmount = BigInt(amount) * 10_000n;
					const attempt = await kit.internalAdapter.createPaymentAttempt({
						payment_intent_id: intentId,
						provider: PROVIDER,
						network: NETWORK,
						account: RECEIVING,
						flow: "PAYER_TRANSFER",
						status: "PENDING",
						amount,
						currency,
						asset_id: ASSET,
						asset_symbol: "USDC",
						asset_decimals: 6,
						asset_unit: currency,
						asset_amount: assetAmount,
						provider_reference: null,
					});
					const paymentRegistry = new ProviderRegistry().register(
						lateTransferAdapter({ transaction, amount: assetAmount, matchKey }),
					);
					transferRegistry = paymentRegistry;
					await kit.internalAdapter.createPaymentAttemptMatchKey({
						attempt_id: attempt.id,
						provider: PROVIDER,
						network: NETWORK,
						match_key: matchKey,
					});
					const receipt = await kit.internalAdapter.createPaymentReceipt({
						provider: PROVIDER,
						network: NETWORK,
						asset_id: ASSET,
						asset_amount: assetAmount.toString(),
						provider_transaction_id: transaction,
						payment_reference: transaction,
						amount,
						currency,
						provider_transaction_time: "20300101000000",
						occurred_at: Math.floor(START.getTime() / 1000),
						account: RECEIVING,
						payer_phone_number: "",
						payer_type: "address",
						payer_identifier: PAYER,
						payer_is_masked: false,
						raw: { transaction, match_keys: [matchKey] },
					});
					return {
						id: attempt.id,
						verify: (internalAdapter: InternalAdapter) =>
							handleReceiptVerify(
								{ receipt_id: receipt.id, network: NETWORK },
								{
									context: { ...context, internalAdapter, paymentRegistry },
									internalAdapter,
									adapter: kit.adapter,
									queues,
									apiVersion: DEFAULT_VERSION,
								},
							),
					};
				};
				const { id: attemptId, verify } = await prepare();
				const allocations = async () =>
					(
						await kit.pool.query(
							"select amount::int, currency from payment_receipt_allocations where payment_intent_id = $1",
							[intentId],
						)
					).rows;
				await expect(
					verify({
						...kit.internalAdapter,
						createEvent: async (event) => {
							if (event.type === EventsEnum.INVOICE_PAID)
								throw new Error("invoice event unavailable");
							return kit.internalAdapter.createEvent(event);
						},
					}),
				).rejects.toThrow("invoice event unavailable");
				expect(await intentStatus(intentId)).toBe(
					PaymentIntentStatus.PROCESSING,
				);
				expect(
					(await kit.internalAdapter.findPaymentAttempt(attemptId))?.status,
				).toBe("PENDING");
				expect((await invoiceRow(invoiceId))?.status).toBe(InvoiceStatus.OPEN);
				expect(await eventCount("payment_intent.succeeded", intentId)).toBe(0);
				expect(await ledgerRows(intentId)).toBe(0);
				expect(await allocations()).toEqual([]);

				await verify(kit.internalAdapter);
				await verify(kit.internalAdapter);
				expect(await intentStatus(intentId)).toBe(
					PaymentIntentStatus.SUCCEEDED,
				);
				expect(await invoiceRow(invoiceId)).toMatchObject({
					status: InvoiceStatus.PAID,
					amount_paid: amount,
					amount_due: 0,
				});
				expect(await eventCount("invoice.paid", invoiceId)).toBe(1);
				expect(await eventCount("payment_intent.succeeded", intentId)).toBe(1);
				expect(await ledgerRows(intentId)).toBe(2);
				expect(await allocations()).toEqual([{ amount, currency }]);
				expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
			},
		);

		test("amount_paid records the captured amount, not the invoice total", async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedOpenInvoice(customer.id, 30000);
			const intentId = await seedIntent(
				customer,
				invoiceId,
				20000,
				PaymentIntentStatus.PROCESSING,
			);

			await callback(success(intentId, 20000));

			expect(await invoiceRow(invoiceId)).toMatchObject({
				status: InvoiceStatus.OPEN,
				amount_paid: 20000,
				amount_due: 10000,
			});
			expect(await eventCount("invoice.paid", invoiceId)).toBe(0);
		});

		const succeededButUnsettled = async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedOpenInvoice(customer.id, 1500);
			const intentId = await seedIntent(
				customer,
				invoiceId,
				1500,
				PaymentIntentStatus.SUCCEEDED,
			);
			return { customer, invoiceId, intentId };
		};

		test("auto-charge of an OPEN invoice whose intent already SUCCEEDED settles it instead of charging again", async () => {
			const { invoiceId, intentId } = await succeededButUnsettled();

			await handleInvoiceAutoCharge(
				context,
				partialFake<Job<InvoiceJobData>>({
					id: "settle-test",
					data: { type: "auto_charge", data: { invoice_id: invoiceId } },
				}),
				kit.internalAdapter,
				queues,
				kit.adapter,
			);

			expect(await intentsForInvoice(invoiceId)).toEqual([
				PaymentIntentStatus.SUCCEEDED,
			]);
			expect(await invoiceRow(invoiceId)).toMatchObject({
				status: InvoiceStatus.PAID,
				amount_paid: 1500,
				payment_intent_id: intentId,
			});
		});

		test("POST /invoices/:id/pay on an OPEN invoice whose intent already SUCCEEDED settles it instead of charging again", async () => {
			const { customer, invoiceId } = await succeededButUnsettled();
			const paymentMethod = await kit.internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				payer: { type: "phone", value: customer.phone_number! },
				provider: "wallet",
			});

			// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
			const payInvoiceRoute = payInvoice(rateLimiters) as DirectEndpoint;
			const response = await payInvoiceRoute({
				method: "POST",
				params: { id: addPrefix("invoices", invoiceId) },
				body: { payment_method_id: paymentMethod.id },
				context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
					headers: { "idempotency-key": crypto.randomUUID() },
				}),
				asResponse: true,
			});
			if (!(response instanceof Response)) {
				throw new TypeError("route did not return a Response");
			}

			expect(response.status).toBe(200);
			expect(await response.json()).toMatchObject({
				status: InvoiceStatus.PAID,
			});
			expect(await intentsForInvoice(invoiceId)).toEqual([
				PaymentIntentStatus.SUCCEEDED,
			]);
			expect((await invoiceRow(invoiceId))?.amount_paid).toBe(1500);
		});
	},
);
