import { randomUUID } from "node:crypto";

import { daraja } from "@senly/provider/daraja";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Currency, CollectionMethod, Price, Product } from "@senly/shared";
import { Redis } from "ioredis";
import { beforeAll, beforeEach, afterAll, afterEach, vi, expect } from "vitest";

import { createSenly } from "@/core/init";
import { attemptSendJobId, refundSendJobId } from "@/core/queue/queues/jobs";
import {
	handleAttemptSend,
	handleAttemptCheck,
} from "@/core/queue/workers/neutral-payment-jobs";
import {
	handleRefundCheck,
	handleRefundSend,
} from "@/core/queue/workers/neutral-refunds";
import { closeRunningSenly } from "@/core/runtime/instance";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { SenlyOptions } from "@/core/types/init";
import { DEFAULT_VERSION } from "@/core/utils/version";

import { stubDarajaCollectEnv } from "./daraja-env";
import {
	createTestDatabase,
	integrationUnavailableReason,
	type TestDatabase,
} from "./pg-harness";
import {
	createTestRedis,
	redisUnavailableReason,
	type TestRedis,
} from "./redis-harness";

export const refundUnavailable =
	integrationUnavailableReason() ?? redisUnavailableReason();

interface ReversalTransport {
	beforeReply?: () => Promise<void>;
	reply?: () => Response;
}
interface ReversalResultOverrides {
	ConversationID?: string;
	OriginatorConversationID?: string;
	ResultType?: number;
	ResultCode?: string | number;
}
export function darajaRefundFixture() {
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
	beforeEach(async () => {
		await database.reset();
		vi.stubEnv("NODE_ENV", "development");
		vi.stubEnv("SENLY_STUDIO", "1");
		vi.stubEnv("SENLY_SECRET", randomUUID() + randomUUID());
		stubDarajaCollectEnv();
		vi.stubEnv(
			"DARAJA_CALLBACK_TOKEN_SECRET",
			"test-secret-for-signed-callbacks",
		);
		vi.stubEnv("DARAJA_INITIATOR_NAME", "tester");
		vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "test-credential");
		vi.stubEnv("DARAJA_INITIATOR_PASSWORD", "");
	});
	afterEach(async () => {
		await closeRunningSenly();
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
	});
	afterAll(async () => {
		client?.disconnect();
		await Promise.allSettled([database?.teardown(), redis?.teardown()]);
	});
	return async (firstAmount: number, tax?: number) => {
		const transport: ReversalTransport = {};
		const calls: {
			Amount: number;
			TransactionID: string;
			ResultURL: string;
		}[] = [];
		const reversalIds = (number: number) => ({
			ConversationID: "conversation-" + number,
			OriginatorConversationID: "originator-" + number,
		});
		let callback = "";
		const newIds = () => ({
			MerchantRequestID: "merchant-" + randomUUID(),
			CheckoutRequestID: "checkout-" + randomUUID(),
		});
		const requests = new Map<string, ReturnType<typeof newIds>>();
		let ids = newIds();
		vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
			if (!url.startsWith("https://sandbox.safaricom.co.ke/"))
				throw new Error("Unexpected request");
			if (init.method === "GET")
				return Response.json({ access_token: "token", expires_in: 3600 });
			const body = JSON.parse(String(init.body));
			if (url.endsWith("/query")) {
				const request = requests.get(body.CheckoutRequestID);
				if (!request) throw new Error("Missing original prompt");
				return Response.json({
					...request,
					ResponseCode: "0",
					ResultCode: "0",
				});
			}
			if (url.endsWith("/reversal/v1/request")) {
				calls.push(body);
				await transport.beforeReply?.();
				if (transport.reply) return transport.reply();
				return Response.json({
					...reversalIds(calls.length),
					ResponseCode: "0",
					ResponseDescription: "Accepted",
				});
			}
			callback = body.CallBackURL;
			requests.set(ids.CheckoutRequestID, ids);
			return Response.json({ ...ids, ResponseCode: "0" });
		});
		const billing = createSenly<SenlyOptions>({
			version: DEFAULT_VERSION,
			baseURL: "https://merchant.example",
			basePath: "/billing",
			trustSocketAddress: true,
			database: () => database.adapter,
			redis: ioRedisAdapter({ client }),
			providers: { mobile: daraja() },
			mode: "test",
			...(tax !== undefined && { tax: { vatBasis: "cash" as const } }),
			telemetry: { enabled: false },
		});
		const ctx = await billing.$context;
		const store = ctx.internalAdapter;
		const deps = {
			context: ctx,
			queues: ctx.internalQueues!,
			internalAdapter: store,
			adapter: ctx.adapter,
			apiVersion: DEFAULT_VERSION,
		} as const;
		const phone = "+254712345678";
		const customer = await store.createCustomer({
			first_name: "Amina",
			email: "buyer@example.test",
			phone_number: phone,
		});
		const product =
			tax === undefined
				? undefined
				: await store.createProduct(
						productCreateRequestSchema.parse({
							name: "Book",
							type: Product.SERVICE,
							tax,
						}),
					);
		let purchases = 0;
		const purchase = async (amount: number) => {
			purchases++;
			const receipt = "ABC" + String(1234566 + purchases);
			ids = newIds();
			const payerPhone = "+2547" + String(12345677 + purchases);
			const method = await store.createPaymentMethod({
				customer_id: customer.id,
				payer: { type: "phone", value: payerPhone },
				provider: "mobile",
			});
			const price =
				product &&
				(await store.createPrice(
					priceCreateSchema.parse({
						product_id: product.id,
						unit_amount: amount,
						currency: Currency.KES,
						type: Price.ONE_TIME,
					}),
				));
			const draft = await store.createInvoice({
				currency: Currency.KES,
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
				...(!price && { days_until_due: 7 }),
			});
			await store.createInvoiceItem({
				invoice_id: draft.id,
				description: "Book",
				price_id: price?.id,
				quantity: 1,
				unit_amount: amount,
				currency: Currency.KES,
			});
			await store.finalizeInvoice(draft.id);
			const invoice = await billing.invoices.pay(
				{ id: draft.id, payment_method_id: method.id },
				{ idempotencyKey: randomUUID() },
			);
			const pending = await store.findPaymentIntentById(
				invoice.payment_intent_id!,
			);
			if (!pending?.latest_attempt)
				throw new Error("Expected an invoice payment");
			const job = await deps.queues.payment.getJob(
				attemptSendJobId(pending.latest_attempt.id),
			);
			if (job?.data.type !== "attempt_send")
				throw new Error("Expected a queued phone prompt");
			await handleAttemptSend(job.data.data, deps);
			const callbackBody = JSON.stringify({
				Body: {
					stkCallback: {
						...ids,
						ResultCode: 0,
						ResultDesc: "Success",
						CallbackMetadata: {
							Item: [
								{ Name: "PhoneNumber", Value: payerPhone.slice(1) },
								{ Name: "TransactionDate", Value: 20261223123456 },
								{ Name: "Amount", Value: pending.amount / 100 },
								{ Name: "MpesaReceiptNumber", Value: receipt },
							],
						},
					},
				},
			});
			const reply = await billing.handler(
				new Request(callback, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: callbackBody,
				}),
				{ remoteAddress: "196.201.214.200" },
			);
			expect(await reply.json()).toMatchObject({ ResultCode: 0 });
			await handleAttemptCheck(
				{ attempt_id: pending.latest_attempt.id, network: "mpesa" },
				deps,
			);
			const intent = await store.findPaymentIntentById(pending.id);
			if (intent?.status !== "SUCCEEDED")
				throw new Error("Expected settled payment");
			return { intent, receipt, invoice, callback, ids, callbackBody };
		};
		const check = (refund_id: string, attempt = 0) =>
			handleRefundCheck({ refund_id, attempt }, deps);
		const deliver = async (
			success: boolean,
			number = calls.length,
			overrides: ReversalResultOverrides = {},
			status = 200,
		) => {
			const sent = calls[number - 1];
			if (!sent) throw new Error("Missing a refund request");
			const result = await billing.handler(
				new Request(sent.ResultURL, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						Result: {
							...reversalIds(number),
							ResultCode: success ? 0 : 1,
							ResultType: 0,
							ResultDesc: success ? "Success" : "Rejected",
							TransactionID: "REV" + String(number).padStart(7, "0"),
							...(success && {
								ResultParameters: {
									ResultParameter: [
										{
											Key: "OriginalTransactionID",
											Value: sent.TransactionID,
										},
										{ Key: "Amount", Value: sent.Amount },
										{ Key: "TransCompletedTime", Value: 20261223123556 },
									],
								},
							}),
							...overrides,
						},
					}),
				}),
				{ remoteAddress: "196.201.214.200" },
			);
			expect(result.status).toBe(status);
		};
		const first = await purchase(firstAmount);
		return {
			database,
			billing,
			ctx,
			transport,
			deps,
			async start(amount?: number) {
				const { id } = await billing.refunds.create(
					{ payment_intent_id: first.intent.id, amount },
					{ idempotencyKey: randomUUID() },
				);
				await billing.refunds.process({ id });
				return id;
			},
			...first,
			purchase,
			calls,
			create: (amount?: number, idempotencyKey: string = randomUUID()) =>
				billing.refunds.create(
					{ payment_intent_id: first.intent.id, amount },
					{ idempotencyKey },
				),
			send: async (refund_id: string) => {
				const job = await deps.queues.payment.getJob(
					refundSendJobId(refund_id),
				);
				if (job?.data.type !== "refund_send")
					throw new Error("Missing refund job");
				const sent = await handleRefundSend(job.data.data, deps);
				await job.remove();
				return sent;
			},
			deliver,
			check,
			answer: async (
				refund_id: string,
				success: boolean,
				number = calls.length,
			) => {
				await deliver(success, number);
				await check(refund_id);
				return billing.refunds.retrieve({ id: refund_id });
			},
		};
	};
}
