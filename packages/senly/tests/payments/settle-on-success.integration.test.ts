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
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { createQueues } from "@/core/queue/queues/queue.config";
import { handleInvoiceAutoCharge } from "@/core/queue/workers/invoices";
import { handleAttemptCheck } from "@/core/queue/workers/neutral-payment-jobs";
import { handleReceiptVerify } from "@/core/queue/workers/neutral-receipts";
import { handlePaymentCallbackDurable } from "@/core/queue/workers/payments";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type {
	InternalQueues,
	InvoiceJobData,
	PaymentCallbackJobData,
} from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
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

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

describe.skipIf(skip !== null)(
	"a provider success always lands on the invoice (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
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
				paymentRegistry: createTestPaymentRegistry(),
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
			invoiceId: string,
			amount: number,
			status: PaymentIntentStatus,
			currency: Currency = Currency.KES,
		) => {
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount,
				currency,
				phone_number: customer.phone_number ?? "+254700000000",
				customer_id: customer.id,
				provider: currency === Currency.USD ? PROVIDER : "DARAJA",
				invoice_id: invoiceId,
			});
			await kit.pool.query(
				"update payment_intents set status = $2, canceled_at = $3, completed_at = $4 where id = $1",
				[
					stripPrefix(intent.id),
					status,
					status === PaymentIntentStatus.CANCELED ? new Date() : null,
					status === PaymentIntentStatus.SUCCEEDED ? new Date() : null,
				],
			);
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
			provider: "DARAJA",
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
			data: PaymentCallbackJobData & { phone_number?: string },
			internalAdapter: InternalAdapter = kit.internalAdapter,
		) =>
			handlePaymentCallbackDurable(
				data,
				context,
				internalAdapter,
				kit.adapter,
				DEFAULT_VERSION,
			);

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
					(job.data.type === "refund_send" ||
						job.data.type === "refund_initiation") &&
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

		test("a success callback reporting 2547… settles an intent stored as +2547…", async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedOpenInvoice(customer.id, 3000);
			const intentId = await seedIntent(
				customer,
				invoiceId,
				3000,
				PaymentIntentStatus.PROCESSING,
			);
			const reported = (customer.phone_number ?? "").replace(/^\+/, "");
			expect(reported).toMatch(/^2547\d{8}$/);

			await callback({ ...success(intentId, 3000), phone_number: reported });

			expect(await intentStatus(intentId)).toBe(PaymentIntentStatus.SUCCEEDED);
			expect(await invoiceRow(invoiceId)).toMatchObject({
				status: InvoiceStatus.PAID,
			});
		});

		test("a success callback reporting another phone leaves the intent unsettled", async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedOpenInvoice(customer.id, 3000);
			const intentId = await seedIntent(
				customer,
				invoiceId,
				3000,
				PaymentIntentStatus.PROCESSING,
			);

			await callback({
				...success(intentId, 3000),
				phone_number: "254799999999",
			});

			expect(await intentStatus(intentId)).toBe(PaymentIntentStatus.PROCESSING);
		});

		test("a success callback for an intent canceled while the prompt was open settles its invoice", async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedOpenInvoice(customer.id, 3000);
			const intentId = await seedIntent(
				customer,
				invoiceId,
				3000,
				PaymentIntentStatus.CANCELED,
			);

			await callback(success(intentId, 3000));

			expect(await intentStatus(intentId)).toBe(PaymentIntentStatus.SUCCEEDED);
			expect(await ledgerRows(intentId)).toBeGreaterThan(0);
			expect(await invoiceRow(invoiceId)).toMatchObject({
				status: InvoiceStatus.PAID,
				amount_paid: 3000,
				amount_due: 0,
			});
			const { rows } = await kit.pool.query<{ status: string }>(
				"select status from provider_event_records where payment_intent_id = $1",
				[intentId],
			);
			expect(rows.map((row) => row.status)).toEqual(["processed"]);
		});

		test("a late success for an intent already marked FAILED is recorded", async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedOpenInvoice(customer.id, 3000);
			const intentId = await seedIntent(
				customer,
				invoiceId,
				3000,
				PaymentIntentStatus.FAILED,
			);

			await callback(success(intentId, 3000));

			expect(await intentStatus(intentId)).toBe(PaymentIntentStatus.SUCCEEDED);
			expect(await ledgerRows(intentId)).toBeGreaterThan(0);
			expect((await invoiceRow(invoiceId))?.status).toBe(InvoiceStatus.PAID);
		});

		test("a late success whose invoice was voided is refunded in full", async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedOpenInvoice(customer.id, 3000);
			const intentId = await seedIntent(
				customer,
				invoiceId,
				3000,
				PaymentIntentStatus.CANCELED,
			);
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
			expect(await refundInitiationJobs(refundId)).toHaveLength(1);
			expect(await eventCount("refund.created", refundId)).toBe(1);
		});

		test("a late success whose invoice another payment already paid is refunded in full", async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedOpenInvoice(customer.id, 3000);
			const canceledId = await seedIntent(
				customer,
				invoiceId,
				3000,
				PaymentIntentStatus.CANCELED,
			);
			const winnerId = await seedIntent(
				customer,
				invoiceId,
				3000,
				PaymentIntentStatus.PROCESSING,
			);
			await callback(success(winnerId, 3000));
			expect(await invoiceRow(invoiceId)).toMatchObject({
				status: InvoiceStatus.PAID,
				payment_intent_id: winnerId,
			});

			await callback(success(canceledId, 3000));

			expect(await intentStatus(canceledId)).toBe(
				PaymentIntentStatus.SUCCEEDED,
			);
			expect(await ledgerRows(canceledId)).toBeGreaterThan(0);
			expect(await invoiceRow(invoiceId)).toMatchObject({
				status: InvoiceStatus.PAID,
				amount_paid: 3000,
				payment_intent_id: winnerId,
			});
			const refunds = await refundsFor(canceledId);
			expect(refunds).toMatchObject([
				{ amount: 3000, status: RefundStatus.PROCESSING },
			]);
			expect(await refundInitiationJobs(refunds[0]!.id)).toHaveLength(1);
			expect(await refundsFor(winnerId)).toEqual([]);
		});

		test("a replayed success for a refunded late payment starts no second refund", async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedOpenInvoice(customer.id, 3000);
			const intentId = await seedIntent(
				customer,
				invoiceId,
				3000,
				PaymentIntentStatus.CANCELED,
			);
			await kit.pool.query(
				"update invoices set status = 'VOID', voided_at = now() where id = $1",
				[invoiceId],
			);

			await callback(success(intentId, 3000));
			await callback({
				...success(intentId, 3000),
				provider_event_id: `EVT_REPLAY_${intentId}`,
			});

			expect(await refundsFor(intentId)).toHaveLength(1);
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

		test("the invoice is paid in the same transaction as the intent's success", async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedOpenInvoice(customer.id, 3000);
			const intentId = await seedIntent(
				customer,
				invoiceId,
				3000,
				PaymentIntentStatus.PROCESSING,
			);
			const crashingAfterCommit: InternalAdapter = {
				...kit.internalAdapter,
				findCheckoutSessionByPaymentIntentId: async () => {
					throw new Error("worker crashed after the success commit");
				},
			};

			await expect(
				callback(success(intentId, 3000), crashingAfterCommit),
			).rejects.toThrow("worker crashed after the success commit");

			expect(await intentStatus(intentId)).toBe(PaymentIntentStatus.SUCCEEDED);
			expect(await invoiceRow(invoiceId)).toMatchObject({
				status: InvoiceStatus.PAID,
				amount_paid: 3000,
			});
		});

		test.each(["PUSH_PROMPT", "PAYER_TRANSFER"] as const)(
			"%s rolls back a failed capture and settles exactly once on retry",
			async (flow) => {
				const transfer = flow === "PAYER_TRANSFER";
				const amount = 100;
				const currency = transfer ? Currency.USD : Currency.KES;
				const network = transfer ? NETWORK : "mpesa";
				const provider = transfer ? PROVIDER : "DARAJA";
				const account = transfer ? RECEIVING : "600000";
				const transaction = transfer ? randomHash() : "RCPT_RETRY";
				const matchKey = "settlement-retry";
				const assetAmount = BigInt(amount) * (transfer ? 10_000n : 1n);
				const customer = await seedCustomer();
				const invoiceId = await seedOpenInvoice(customer.id, amount, currency);
				const intentId = await seedIntent(
					customer,
					invoiceId,
					amount,
					PaymentIntentStatus.PROCESSING,
					currency,
				);
				const attempt = await kit.internalAdapter.createPaymentAttempt({
					payment_intent_id: intentId,
					provider,
					network,
					account,
					flow,
					status: "PENDING",
					amount,
					currency,
					asset_id: transfer ? ASSET : currency,
					asset_symbol: transfer ? "USDC" : currency,
					asset_decimals: transfer ? 6 : 2,
					asset_unit: currency,
					asset_amount: assetAmount,
					provider_reference: transfer ? null : matchKey,
				});
				const daraja = context.paymentRegistry.adapter("DARAJA");
				if (!daraja.collect) throw new Error("missing prompt adapter");
				const paymentRegistry = new ProviderRegistry().register(
					transfer
						? lateTransferAdapter({
								transaction,
								amount: assetAmount,
								matchKey,
							})
						: {
								...daraja,
								collect: {
									...daraja.collect,
									query: async () => ({
										status: "succeeded",
										receipt: transaction,
										amount: assetAmount,
										payer: customer.phone_number ?? null,
										raw: {},
									}),
								},
							},
				);
				const deps = (internalAdapter: InternalAdapter) => ({
					context: { ...context, internalAdapter, paymentRegistry },
					internalAdapter,
					adapter: kit.adapter,
					queues,
					apiVersion: DEFAULT_VERSION,
				});
				let receiptId: string | undefined;
				if (transfer) {
					await kit.internalAdapter.createPaymentAttemptMatchKey({
						attempt_id: attempt.id,
						provider,
						network,
						match_key: matchKey,
					});
					const receipt = await kit.internalAdapter.createPaymentReceipt({
						provider,
						network,
						asset_id: ASSET,
						asset_amount: assetAmount.toString(),
						provider_transaction_id: transaction,
						payment_reference: transaction,
						amount,
						currency,
						provider_transaction_time: "20300101000000",
						occurred_at: Math.floor(START.getTime() / 1000),
						account,
						payer_phone_number: "",
						payer_type: "address",
						payer_identifier: PAYER,
						payer_is_masked: false,
						raw: { transaction, match_keys: [matchKey] },
					});
					receiptId = receipt.id;
				}
				const verify = (internalAdapter: InternalAdapter) =>
					receiptId
						? handleReceiptVerify(
								{ receipt_id: receiptId, network },
								deps(internalAdapter),
							)
						: handleAttemptCheck(
								{ attempt_id: attempt.id, network },
								deps(internalAdapter),
							);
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
					(await kit.internalAdapter.findPaymentAttempt(attempt.id))?.status,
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
				provider: "DARAJA",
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
