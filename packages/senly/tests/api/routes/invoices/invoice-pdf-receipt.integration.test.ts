import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { CollectionMethod, Currency } from "@senly/shared";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createSenly } from "@/core/init";
import { resetRedis } from "@/core/redis";
import { tunnelEventsToken } from "@/core/security";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestDatabase } from "@/test-support/pg-harness";
import { createTestDatabase } from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";
import { testClockUnavailable } from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const BASE_URL = "http://localhost:3000";
const SECRET =
	"6e2a4c8b0d1f3a5c7e9b1d3f5a7c9e0b2d4f6a8c0e1b3d5f7a9c2e4b6d8f0a1c";
const FULL_PHONE = "+254712345678";
const ENV_OVERRIDES: Record<string, string | undefined> = {
	NODE_ENV: "development",
	SENLY_STUDIO: undefined,
	SENLY_WEBHOOK_SECRET: SECRET,
	DARAJA_CONSUMER_KEY: "test-consumer-key",
	DARAJA_CONSUMER_SECRET: "test-consumer-secret",
	DARAJA_BUSINESS_SHORT_CODE: "174379",
	DARAJA_PASS_KEY: "test-pass-key",
};

type ErrorBody = { error: { code: string } };

describe.skipIf(skip !== null)(
	"invoice PDF and receipt PDF (real PostgreSQL + Redis)",
	() => {
		let database: TestDatabase;
		let redis: TestRedis;
		let client: Redis;
		let senly: Payment<SenlyOptions>;
		let seq = 0;
		const savedEnv: Record<string, string | undefined> = {};

		beforeAll(async () => {
			for (const [key, value] of Object.entries(ENV_OVERRIDES)) {
				savedEnv[key] = process.env[key];
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
			database = await createTestDatabase();
			redis = await createTestRedis();
			client = new Redis({
				host: redis.host,
				port: redis.port,
				lazyConnect: true,
				maxRetriesPerRequest: null,
			});
			await client.connect();
			resetRedis();
			senly = createSenly<SenlyOptions>({
				appName: "invoice-pdf-receipt",
				baseURL: BASE_URL,
				version: DEFAULT_VERSION,
				database: () => database.adapter,
				redis: ioRedisAdapter({ client }),
				testClocks: true,
			});
			await senly.$context;
		}, 120_000);

		afterAll(async () => {
			const queues = await senly?.$queues;
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			resetRedis();
			client?.disconnect();
			await redis?.teardown();
			await database?.teardown();
			for (const [key, value] of Object.entries(savedEnv)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}, 120_000);

		const send = (method: string, path: string, body?: unknown) =>
			senly.handler(
				new Request(`${BASE_URL}/api/billing${path}`, {
					method,
					headers: {
						"content-type": "application/json",
						"idempotency-key": crypto.randomUUID(),
						authorization: `Bearer ${tunnelEventsToken(SECRET)}`,
					},
					...(body !== undefined && { body: JSON.stringify(body) }),
				}),
			);

		const created = async <T>(path: string, body: unknown): Promise<T> => {
			const response = await send("POST", path, body);
			const json = (await response.json()) as T;
			expect(
				[200, 201],
				`${path}: ${response.status} ${JSON.stringify(json)}`,
			).toContain(response.status);
			return json;
		};

		const draftInvoice = async (lines: number[], phone?: string) => {
			seq += 1;
			const customer = await created<{ id: string }>("/customers", {
				email: `pdf-${seq}-${crypto.randomUUID().slice(0, 8)}@example.com`,
				first_name: "Wanjiku",
				last_name: "Kamau",
				phone_number: phone ?? `+2547130${String(seq).padStart(5, "0")}`,
			});
			const invoice = await created<{ id: string }>("/invoices", {
				customer_id: customer.id,
				currency: Currency.KES,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			for (const [index, unitAmount] of lines.entries()) {
				await database.internalAdapter.createInvoiceItem({
					invoice_id: invoice.id,
					description: `Line ${index + 1}`,
					quantity: 1,
					unit_amount: unitAmount,
					currency: Currency.KES,
				});
			}
			return invoice.id;
		};

		const finalize = async (id: string) =>
			created<{ number: string | null; status: string }>(
				`/invoices/${id}/finalize`,
				{},
			);

		const tokenOf = async (id: string) => {
			const { rows } = await database.pool.query<{ payment_token: string }>(
				"select payment_token from invoices where id = $1",
				[id.replace(/^in_/, "")],
			);
			return rows[0]?.payment_token ?? "pay_missing";
		};

		const pdfText = async (response: Response) =>
			new TextDecoder("latin1").decode(await response.arrayBuffer());

		test("a finalized invoice downloads as INV-000001.pdf, shown inline and never cached", async () => {
			const id = await draftInvoice([5_000]);
			await finalize(id);

			const response = await send("GET", `/invoices/${id}/pdf`);
			const text = await pdfText(response);

			expect({
				status: response.status,
				type: response.headers.get("content-type"),
				disposition: response.headers.get("content-disposition"),
				cache: response.headers.get("cache-control"),
				header: text.slice(0, 5),
				title: text.includes("(Invoice INV-000001)"),
			}).toEqual({
				status: 200,
				type: "application/pdf",
				disposition: 'inline; filename="INV-000001.pdf"',
				cache: "private, no-store",
				header: "%PDF-",
				title: true,
			});
		}, 120_000);

		test("a draft invoice answers INVOICE_NOT_FINALIZED with 409 and returns no PDF", async () => {
			const id = await draftInvoice([5_000]);

			const response = await send("GET", `/invoices/${id}/pdf`);
			const body = (await response.json()) as ErrorBody;

			expect([response.status, body.error.code]).toEqual([
				409,
				"INVOICE_NOT_FINALIZED",
			]);
		}, 120_000);

		test("a paid invoice's receipt shows the masked phone number and never the full number", async () => {
			const id = await draftInvoice([1_000, -1_000], FULL_PHONE);
			const finalized = await finalize(id);
			const response = await send(
				"GET",
				`/pay/${await tokenOf(id)}/receipt.pdf`,
			);
			const text = await pdfText(response);

			expect(finalized.status).toBe("PAID");
			expect({
				status: response.status,
				disposition: response.headers.get("content-disposition"),
				cache: response.headers.get("cache-control"),
				masked: text.includes("(07••••5678)"),
				name: text.includes("(Wanjiku Kamau)"),
				hasEmail: text.includes("@example.com"),
				full: ["254712345678", "0712345678", "712345678", "2345678"].filter(
					(digits) => text.includes(digits),
				),
			}).toEqual({
				status: 200,
				disposition: `inline; filename="${finalized.number}-receipt.pdf"`,
				cache: "private, no-store",
				masked: true,
				name: true,
				hasEmail: false,
				full: [],
			});
		}, 120_000);

		test("the receipt route answers 404, 409 and 410 for an unknown token, an open invoice and a void invoice", async () => {
			const openId = await draftInvoice([5_000]);
			await finalize(openId);
			const voidId = await draftInvoice([5_000]);
			await finalize(voidId);
			const voided = await send("POST", `/invoices/${voidId}/void`, {});

			const unknown = await send("GET", "/pay/pay_does_not_exist/receipt.pdf");
			const open = await send(
				"GET",
				`/pay/${await tokenOf(openId)}/receipt.pdf`,
			);
			const gone = await send(
				"GET",
				`/pay/${await tokenOf(voidId)}/receipt.pdf`,
			);

			expect(voided.status).toBe(200);
			expect([
				[unknown.status, ((await unknown.json()) as ErrorBody).error.code],
				[open.status, ((await open.json()) as ErrorBody).error.code],
				[gone.status, ((await gone.json()) as ErrorBody).error.code],
			]).toEqual([
				[404, "PAYMENT_LINK_NOT_FOUND"],
				[409, "RECEIPT_NOT_AVAILABLE"],
				[410, "PAYMENT_LINK_UNAVAILABLE"],
			]);
		}, 120_000);
	},
);
