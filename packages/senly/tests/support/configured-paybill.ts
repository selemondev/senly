import { daraja } from "@senly/provider/daraja";
import { formatDarajaPullWindowDate } from "@senly/provider/daraja/protocol";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { CollectionMethod } from "@senly/shared";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, expect, vi } from "vitest";

import { addPrefix, stripPrefix } from "@/core/db/utils";
import { createSenly } from "@/core/init";
import { receiptVerifyJobId } from "@/core/queue/queues/jobs";
import { handleReceiptVerify } from "@/core/queue/workers/neutral-receipts";
import { resetRedis } from "@/core/redis";
import { tunnelEventsToken } from "@/core/security";
import type { SenlyOptions } from "@/core/types/init";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

export const paybillUnavailable =
	integrationUnavailableReason() ?? redisUnavailableReason();

export const paybill = (
	transactionId: string,
	account: string,
	amount = "100",
	payer = "254700000001",
) => ({
	TransactionType: "Pay Bill",
	TransID: transactionId,
	TransAmount: amount,
	BusinessShortCode: "600000",
	BillRefNumber: account,
	InvoiceNumber: "",
	OrgAccountBalance: "150.00",
	ThirdPartyTransID: "",
	MSISDN: payer,
	FirstName: "Wanjiru",
	MiddleName: "Akinyi",
	LastName: "Otieno",
});

export async function openPaybill(missed?: ReturnType<typeof paybill>) {
	vi.stubEnv("NODE_ENV", "development");
	vi.stubEnv("SENLY_STUDIO", missed ? "" : "1");
	vi.stubEnv(
		"SENLY_SECRET",
		"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a",
	);
	stubDarajaCollectEnv();
	vi.stubEnv(
		"DARAJA_CALLBACK_TOKEN_SECRET",
		"a-test-secret-unique-to-the-store",
	);
	vi.stubEnv("DARAJA_C2B_ENABLED", "true");
	vi.stubEnv("DARAJA_C2B_VERIFICATION", "pull");
	const [database, redis] = await Promise.all([
		createTestDatabase(),
		createTestRedis(),
	]);
	const client = new Redis({
		host: redis.host,
		port: redis.port,
		lazyConnect: true,
		maxRetriesPerRequest: null,
	});
	await client.connect();
	resetRedis();
	const time = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
	const transTime = new Date(time.getTime() + 10800000)
		.toISOString()
		.replace(/\D/g, "")
		.slice(0, 14);
	type Body = ReturnType<typeof paybill>;
	const ledger = new Map<string, Body>();
	if (missed) ledger.set(missed.TransID, missed);
	type PullStub = {
		requests: { OffSetValue: string; StartDate: string; EndDate: string }[];
		respond?: (offset: number) => Response | undefined;
	};
	const pull: PullStub = { requests: [] };
	vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
		if (!url.startsWith("https://sandbox.safaricom.co.ke/"))
			throw new Error("Unexpected network destination");
		if (init.method === "GET")
			return Response.json({ access_token: "test", expires_in: 3599 });
		if (!url.includes("pulltransactions"))
			throw new Error("Unexpected provider operation");
		const request = JSON.parse(String(init.body));
		pull.requests.push(request);
		const custom = pull.respond?.(Number(request.OffSetValue));
		if (custom) return custom;
		const recorded = formatDarajaPullWindowDate(time.getTime());
		const rows =
			recorded < request.StartDate || recorded > request.EndDate
				? []
				: Array.from(ledger.values(), (row) => ({
						transactionId: row.TransID,
						billreference: row.BillRefNumber.trim(),
						amount: row.TransAmount,
						trxDate: time.toISOString(),
						transactiontype: "c2b-pay-bill-debit",
					}));
		return Response.json(
			request.OffSetValue === "0" && rows.length
				? { ResponseCode: "1000", ResponseMessage: "Success", Response: [rows] }
				: {
						ResponseCode: "1001",
						ResponseMessage: "No transactions",
						Response: "[[]]",
					},
		);
	});
	const app = createSenly<SenlyOptions>({
		version: DEFAULT_VERSION,
		baseURL: "https://merchant.example",
		trustSocketAddress: true,
		database: () => database.adapter,
		redis: ioRedisAdapter({ client }),
		providers: { mobile: daraja() },
		telemetry: { enabled: false },
	});
	const context = await app.$context;
	const store = context.internalAdapter;
	const post = async (
		body: Body,
		name: "c2bConfirmation" | "c2bValidation" = "c2bConfirmation",
		expectedStatus = 200,
		timestamp = transTime,
	) => {
		const route = context.paymentRegistry.configured!.callbacks.find(
			(c) => c.name === name,
		);
		if (!route) throw new Error("Missing Paybill callback route");
		const response = await app.handler(
			new Request(route.url, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ ...body, TransTime: timestamp }),
			}),
			{ remoteAddress: "196.201.214.200" },
		);
		expect(response.status).toBe(expectedStatus);
		return response.ok ? response.json() : null;
	};
	const receive = async (body: Body) => {
		await post(body);
		const row = await store.findPaymentReceiptByProviderTransactionId(
			"mobile",
			"mpesa",
			body.TransID,
		);
		if (!row) throw new Error("Missing receipt for " + body.TransID);
		const job = await context.internalQueues!.payment.getJob(
			receiptVerifyJobId(row.id),
		);
		if (job?.data.type !== "receipt_verify")
			throw new Error("Missing verification job");
		const data = job.data.data;
		return {
			row,
			verify: () =>
				handleReceiptVerify(data, {
					context,
					adapter: context.adapter,
					internalAdapter: store,
					apiVersion: DEFAULT_VERSION,
				}),
		};
	};
	const settle = async (body: Body) => {
		ledger.set(body.TransID, body);
		const { row, verify } = await receive(body);
		await verify();
		return store.findPaymentReceiptById(row.id);
	};
	const credit = async (
		receiptId: string,
		customerId: string,
		action: "credit" | "resolve" = "credit",
	) => {
		const customer = addPrefix("customers", stripPrefix(customerId));
		const payload =
			action === "resolve"
				? {
						customer,
						actor: "ops@example.com",
						action: "credit_customer",
						note: "Confirm receipt assignment",
					}
				: { customer };
		const id = addPrefix("payment_receipts", stripPrefix(receiptId));
		const response = await app.handler(
			new Request(
				"https://merchant.example/api/billing/payment_receipts/" +
					id +
					"/" +
					action,
				{
					method: "POST",
					headers: {
						"content-type": "application/json",
						"idempotency-key": crypto.randomUUID(),
						authorization: "Bearer " + tunnelEventsToken(context.secret),
					},
					body: JSON.stringify(payload),
				},
			),
		);
		return { status: response.status, body: await response.json() };
	};
	const customer = async (phone?: string) => {
		const owner = await store.createCustomer({
			first_name: "Wanjiru",
			email: crypto.randomUUID() + "@example.com",
			phone_number: phone,
		});
		await database.pool.query(
			"update customers set created_at=$1 where id=$2",
			[time, stripPrefix(owner.id)],
		);
		return owner;
	};
	const invoice = async (number = "INV-000001", amountKesMinor = 10000) => {
		const owner = await customer();
		const draft = await store.createInvoice({
			currency: "KES",
			customer_id: owner.id,
			collection_method: CollectionMethod.SEND_INVOICE,
		});
		await database.pool.query(
			`update invoices set status='OPEN', subtotal=$1, total=$1, amount_due=$1,
			 number=$3, vat_basis='cash', created_at=$4, finalized_at=$4 where id=$2`,
			[amountKesMinor, stripPrefix(draft.id), number, time],
		);
		return {
			number,
			id: stripPrefix(draft.id),
			customerId: stripPrefix(owner.id),
			reference: owner.account_reference!,
		};
	};
	const counts = async () => {
		const { rows } = await database.pool.query(`select
		(select count(*)::int from payment_receipts) as receipts,
		(select count(*)::int from payment_intents where status='SUCCEEDED') as intents,
		(select count(*)::int from transactions) as transactions,
		(select count(*)::int from customer_balance_transactions where type='PAYMENT_RECEIPT') as credits,
		(select count(*)::int from invoices where status='PAID') as paid`);
		return rows[0];
	};
	return {
		app,
		counts,
		customer,
		invoice,
		pull,
		time,
		credit,
		kit: { ...database, internalAdapter: store },
		context,
		settle,
		receive,
		ledger,
		post,
		async reset() {
			ledger.clear();
			pull.requests.length = 0;
			pull.respond = undefined;
			await database.reset();
		},
		async close() {
			await app.close();
			resetRedis();
			client.disconnect();
			await Promise.all([redis.teardown(), database.teardown()]);
			vi.unstubAllEnvs();
			vi.unstubAllGlobals();
		},
	};
}
export function usePaybill() {
	let fixture: Awaited<ReturnType<typeof openPaybill>>;
	beforeAll(async () => {
		fixture = await openPaybill();
	}, 120000);
	beforeEach(async () => {
		await fixture.reset();
	});
	afterAll(async () => {
		await fixture?.close();
	}, 120000);
	return () => fixture;
}
