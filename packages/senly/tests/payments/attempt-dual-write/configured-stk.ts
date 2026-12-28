import { randomUUID } from "node:crypto";

import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { CollectionMethod, Currency } from "@senly/shared";
import { Redis } from "ioredis";
import { beforeAll, afterAll, expect, vi } from "vitest";

import { createSenly } from "@/core/init";
import { attemptSendJobId } from "@/core/queue/queues/jobs";
import {
	handleAttemptCheck,
	handleAttemptSend,
} from "@/core/queue/workers/neutral-payment-jobs";
import type { SenlyOptions } from "@/core/types/init";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { darajaFixtureEnv, testDarajaProvider } from "@/test-support/daraja";
import {
	type MigratedEngine,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { createTestRedis } from "@/test-support/redis-harness";

export const AMOUNT = 150000;
export async function setupPromptMerchant(
	engine: MigratedEngine,
	account: string,
	till?: string,
	transport?: (url: string, init: RequestInit) => Promise<Response>,
) {
	const db = await startMigratedDatabase(engine, schemaWithout([]));
	const redis = await createTestRedis();
	const client = new Redis({
		host: redis.host,
		port: redis.port,
		lazyConnect: true,
		maxRetriesPerRequest: null,
	});
	await client.connect();
	vi.stubEnv("SENLY_SECRET", randomUUID() + randomUUID());
	vi.stubEnv("SENLY_STUDIO", "1");
	vi.stubEnv("NODE_ENV", "development");
	const config = {
		...darajaFixtureEnv(),
		DARAJA_BUSINESS_SHORT_CODE: account,
		DARAJA_TRANSACTION_TYPE: till ? "till" : "paybill",
		DARAJA_TILL_NUMBER: till,
	};
	let callback = "";
	let ids = { MerchantRequestID: "", CheckoutRequestID: "" };
	let code = 0;
	let requested = "";
	let queries = 0;
	vi.stubGlobal(
		"fetch",
		transport ??
			(async (url: string, init: RequestInit) => {
				if (!url.startsWith("https://sandbox.safaricom.co.ke/"))
					throw new Error("Unexpected host");
				if (init.method === "GET")
					return Response.json({ access_token: "test", expires_in: 3600 });
				if (url.endsWith("/query")) {
					queries++;
					return Response.json({
						...ids,
						ResponseCode: "0",
						ResultCode: String(code),
					});
				}
				const body = JSON.parse(String(init.body));
				requested = body.PartyB;
				callback = body.CallBackURL;
				return Response.json({ ...ids, ResponseCode: "0" });
			}),
	);
	const billing = createSenly<SenlyOptions>({
		baseURL: "https://merchant.example",
		version: DEFAULT_VERSION,
		trustSocketAddress: true,
		database: () => db.adapter,
		redis: ioRedisAdapter({ client }),
		providers: { daraja: testDarajaProvider(config) },
		mode: "test",
		telemetry: { enabled: false },
	});
	const context = await billing.$context;
	const internal = context.internalAdapter;
	const queues = context.internalQueues!;
	const deps = {
		context,
		adapter: context.adapter,
		internalAdapter: internal,
		queues,
		apiVersion: DEFAULT_VERSION,
	} as const;
	async function answer(
		intentId: string,
		reference: string,
		phone: string,
		receipt?: string,
	) {
		const intent = await internal.findPaymentIntentById(intentId);
		if (!intent?.latest_attempt) throw new Error("Missing prompt attempt");
		const active = intent.latest_attempt;
		const job = await queues.payment.getJob(attemptSendJobId(active.id));
		if (job?.data.type !== "attempt_send") throw new Error("Missing send job");
		ids = {
			MerchantRequestID: "merchant_" + reference,
			CheckoutRequestID: reference,
		};
		code = receipt ? 0 : 1032;
		callback = "";
		const attempt = await internal.findPaymentAttempt(active.id);
		const owner = till ? account + ":till:" + till : account;
		expect(attempt?.account).toBe(owner);
		expect((await handleAttemptSend(job.data.data, deps)).status).toBe(
			"started",
		);
		expect(requested).toBe(till ?? account);
		const reply = await billing.handler(
			new Request(callback, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					Body: {
						stkCallback: {
							...ids,
							ResultCode: code,
							ResultDesc: code ? "Cancelled" : "Success",
							...(receipt && {
								CallbackMetadata: {
									Item: [
										{ Name: "PhoneNumber", Value: phone.slice(1) },
										{ Name: "Amount", Value: intent.amount / 100 },
										{ Name: "TransactionDate", Value: 20261223123456 },
										{ Name: "MpesaReceiptNumber", Value: receipt },
									],
								},
							}),
						},
					},
				}),
			}),
			{ remoteAddress: "203.0.113.8" },
		);
		expect(await reply.json()).toMatchObject({ ResultCode: 0 });
		const previous = queries;
		await handleAttemptCheck({ attempt_id: active.id, network: "mpesa" }, deps);
		expect(queries).toBe(previous + 1);
		if (receipt) {
			expect((await internal.findPaymentIntentById(intentId))?.status).toBe(
				"SUCCEEDED",
			);
			const stored = await internal.findPaymentReceiptByProviderTransactionId(
				"daraja",
				"mpesa",
				receipt,
			);
			expect(stored?.account).toBe(owner);
		}
	}
	const createCustomer = (phone: string) =>
		internal.createCustomer({
			first_name: "Amina",
			email: randomUUID() + "@example.com",
			phone_number: phone,
		});
	async function payOpenInvoice(id: string, methodId: string) {
		const invoice = await billing.invoices.pay(
			{ id, payment_method_id: methodId },
			{ idempotencyKey: randomUUID() },
		);
		return invoice.payment_intent_id!;
	}
	async function settle(
		kind: "invoice" | "intent",
		phone: string,
		receipt: string,
	) {
		const customer = await createCustomer(phone);
		const method = await internal.createPaymentMethod({
			customer_id: customer.id,
			provider: "daraja",
			payer: { type: "phone", value: phone },
		});
		const details = { customer_id: customer.id, currency: Currency.KES };
		let id: string;
		if (kind === "invoice") {
			const invoice = await internal.createInvoice({
				...details,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			await internal.createInvoiceItem({
				invoice_id: invoice.id,
				description: "Book",
				quantity: 1,
				unit_amount: AMOUNT,
				currency: Currency.KES,
			});
			await internal.finalizeInvoice(invoice.id);
			id = await payOpenInvoice(invoice.id, method.id);
		} else {
			const intent = await billing.paymentIntents.create(
				{ ...details, amount: AMOUNT },
				{ idempotencyKey: randomUUID() },
			);
			const confirmed = await billing.paymentIntents.confirm(
				{ id: intent.id, payment_method: { id: method.id } },
				{ idempotencyKey: randomUUID() },
			);
			id = confirmed.id;
		}
		await answer(id, "ws_CO_" + receipt, phone, receipt);
	}
	const close = async () => {
		await billing.close();
		client.disconnect();
		await Promise.all([redis.teardown(), db.teardown()]);
	};
	return {
		db: { ...db, internal },
		resetRedis: () => client.flushdb(),
		billing,
		deps,
		context,
		queues,
		createCustomer,
		payOpenInvoice,
		answer,
		settle,
		close,
	};
}
export function promptMerchant(
	engine: MigratedEngine,
	account: string,
	till?: string,
) {
	let fixture: Awaited<ReturnType<typeof setupPromptMerchant>>;
	beforeAll(async () => {
		fixture = await setupPromptMerchant(engine, account, till);
	}, 300000);
	afterAll(async () => {
		await fixture?.close();
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
	}, 60000);
	return () => fixture;
}
