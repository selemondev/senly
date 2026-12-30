import { createSenly } from "@senly/core";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

import { invoiceListQuerySchema } from "../src/lanes/domain/contract";
import type {
	InvoiceList,
	InvoiceListQueryInput,
} from "../src/lanes/domain/contract";
import {
	readInvoiceDetail,
	readInvoiceEmailDeliveries,
	readInvoices,
} from "../src/lanes/domain/read";
import type { DomainContext } from "../src/lanes/domain/read";
import { rejection } from "./support/rejection";

const skip = integrationUnavailableReason() ?? redisUnavailableReason();

const DAY_MS = 24 * 60 * 60 * 1000;
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

type Callable<TResult = void> = (context: {
	body?: unknown;
	params?: Record<string, string>;
}) => Promise<TResult>;

type Created = { id: string; number: string };

const rowId = (publicId: string) => publicId.replace(/^[a-z]+_/, "");

describe.skipIf(skip !== null)(
	"studio domain reads invoices (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let cache: TestRedis;
		let client: Redis;
		let senly: {
			$context: Promise<DomainContext>;
			$api: {
				products: { create: Callable<{ default_price: { id: string } }> };
				invoices: {
					create: Callable<Created>;
					finalize: Callable<Created>;
					void: Callable<void>;
				};
				invoiceItems: { create: Callable<void> };
			};
			$queues: Promise<Record<string, { close(): Promise<void> }> | undefined>;
		};
		let ctx: DomainContext;
		let ada = "";
		let bob = "";
		let subscriptionId = "";
		let priceId = "";
		const invoices: Record<string, Created> = {};
		const intents: string[] = [];

		const list = (input: InvoiceListQueryInput): Promise<InvoiceList> =>
			readInvoices(ctx, invoiceListQuerySchema.parse(input));
		const ids = (page: InvoiceList): string[] => page.data.map((row) => row.id);
		const invoice = (role: string): Created => {
			const created = invoices[role];
			if (created === undefined) throw new Error(`no ${role} invoice seeded`);
			return created;
		};

		beforeAll(async () => {
			kit = await createTestDatabase();
			cache = await createTestRedis();

			process.env.SENLY_STUDIO = "1";
			process.env.NODE_ENV = "development";
			process.env.SENLY_SECRET =
				"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a";
			client = new Redis({ host: cache.host, port: cache.port });

			// SAFETY: integration harness passes a real pg Pool and ioredis client into createSenly and narrows the returned handle to the fields read by this test.
			senly = createSenly({
				version: "2026-11-26",
				appName: "studio-invoice-reads-test",
				baseURL: "http://127.0.0.1:4983",
				database: kit.pool,
				// SAFETY: ioredis Redis satisfies the structural client interface expected by ioRedisAdapter across workspace type versions.
				redis: ioRedisAdapter({ client: client as never }),
			} as never) as never;
			ctx = await senly.$context;

			ada = (
				await kit.internalAdapter.createCustomer({
					email: "ada@example.com",
					first_name: "Ada",
					last_name: "Lovelace",
				})
			).id;
			bob = (
				await kit.internalAdapter.createCustomer({
					email: "bob@example.com",
					first_name: "",
				})
			).id;

			const product = await senly.$api.products.create({
				body: {
					name: "Consulting",
					tax: 16,
					default_price_data: { unit_amount: 10_000, currency: "KES" },
				},
			});
			priceId = product.default_price.id;

			type InvoiceSeedBody = {
				customer_id: string;
				collection_method?: string;
				days_until_due?: number;
				description?: string;
			};
			type InvoiceLineSeedBody = {
				description: string;
				unit_amount: number;
				quantity?: number;
				price_id?: string;
			};
			const create = async (role: string, body: InvoiceSeedBody) => {
				invoices[role] = await senly.$api.invoices.create({
					body: { currency: "KES", ...body },
				});
				return invoice(role).id;
			};
			const line = (invoiceId: string, body: InvoiceLineSeedBody) =>
				senly.$api.invoiceItems.create({
					body: { invoice_id: invoiceId, currency: "KES", ...body },
				});
			const finalize = (id: string) =>
				senly.$api.invoices.finalize({ params: { id }, body: {} });

			const send = await create("send", {
				customer_id: ada,
				collection_method: "SEND_INVOICE",
				days_until_due: 14,
				description: "Retainer",
			});
			await line(send, {
				description: "Consulting",
				quantity: 2,
				unit_amount: 10_000,
				price_id: priceId,
			});
			await line(send, { description: "Setup", unit_amount: 5_000 });

			const open = await create("open", { customer_id: ada });
			await line(open, { description: "Support", unit_amount: 7_500 });
			invoices.open = {
				...invoice("open"),
				number: (await finalize(open)).number,
			};

			const voided = await create("voided", { customer_id: bob });
			await line(voided, {
				description: "Cancelled order",
				unit_amount: 1_000,
			});
			await finalize(voided);
			await senly.$api.invoices.void({ params: { id: voided }, body: {} });

			await create("empty", { customer_id: bob });

			const subscription = await kit.pool.query<{ id: string }>(
				`insert into subscriptions
				 (currency, id, customer_id, status, current_period_start, current_period_end, updated_at)
				 values ('KES', gen_random_uuid(), $1, 'ACTIVE', now(), now() + interval '30 days', now())
				 returning id`,
				[rowId(ada)],
			);
			subscriptionId = `sub_${subscription.rows[0]?.id ?? ""}`;
			await kit.pool.query(
				`update invoices set subscription_id = $1 where id = $2`,
				[rowId(subscriptionId), rowId(open)],
			);

			for (const [hoursAgo, status] of [
				[2, "FAILED"],
				[1, "REQUIRES_CONFIRMATION"],
			] as const) {
				const inserted = await kit.pool.query<{ id: string }>(
					`insert into payment_intents
					 (id, customer_id, invoice_id, amount, currency,
					  status, created_at, updated_at)
					 values (gen_random_uuid(), $1, $2, 7500, 'KES',
					  $4, now() - make_interval(hours => $3), now())
					 returning id`,
					[rowId(ada), rowId(open), hoursAgo, status],
				);
				intents.push(`pi_${inserted.rows[0]?.id ?? ""}`);
			}
		}, 240_000);

		afterAll(async () => {
			const queues = await senly?.$queues;
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			client?.disconnect();
			await cache?.teardown();
			await kit?.teardown();
		});

		it("lists newest first, naming each customer from its own row", async () => {
			await kit.unguardedQuery(
				["invoices"],
				`update invoices set customer_name = 'Stale snapshot' where id = $1`,
				[rowId(invoice("send").id)],
			);
			const page = await list({});

			expect(ids(page)).toEqual([
				invoice("empty").id,
				invoice("voided").id,
				invoice("open").id,
				invoice("send").id,
			]);
			expect(page.hasMore).toBe(false);
			expect(page.data.map((row) => [row.status, row.customerName])).toEqual([
				["DRAFT", "bob"],
				["VOID", "bob"],
				["OPEN", "Ada Lovelace"],
				["DRAFT", "Ada Lovelace"],
			]);
			expect(page.data[2]).toMatchObject({
				number: invoice("open").number,
				customerId: ada,
				collectionMethod: "SEND_INVOICE",
				currency: "KES",
				total: 7_500,
				amountDue: 7_500,
				dueDate: null,
			});
			expect(page.data[3]?.createdAt).toMatch(ISO);
			expect(page.data[0]?.draftLineCount).toBe(0);
			expect(page.data[3]?.draftLineCount).toBe(2);

			const snapshot = await kit.pool.query<{ customer_name: string | null }>(
				`select customer_name from invoices where id = $1`,
				[rowId(invoice("send").id)],
			);
			expect(snapshot.rows).toEqual([{ customer_name: "Stale snapshot" }]);
		});

		it("keeps the reminder schedule separate from payments and unconfirmed intents", async () => {
			await kit.pool.query(
				`update invoices
				 set payment_intent_id = $1, attempt_count = 2,
				     next_payment_attempt = '2026-11-20T14:30:00.000Z'
				 where id = $2`,
				[rowId(intents[1] ?? ""), rowId(invoice("open").id)],
			);
			const page = await list({});
			const open = page.data.find((row) => row.id === invoice("open").id);
			expect(open).toMatchObject({
				subscriptionId,
				billingReason: null,
				attemptCount: 2,
				nextReminderAt: "2026-11-19T14:30:00.000Z",
				paymentIntent: { id: intents[1], status: "REQUIRES_CONFIRMATION" },
				accountNumber: expect.stringMatching(/^ACC-/),
				testClock: null,
			});
			const detail = await readInvoiceDetail(ctx, invoice("open").id);
			expect(detail.collection).toMatchObject({
				attemptCount: 2,
				nextReminderAt: "2026-11-19T14:30:00.000Z",
			});
			const empty = page.data.find((row) => row.id === invoice("empty").id);
			expect(empty).toMatchObject({
				subscriptionId: null,
				attemptCount: 0,
				nextReminderAt: null,
				paymentIntent: null,
			});
		});

		it("only looks up delivery status for a known invoice and omits provider payloads", async () => {
			const id = invoice("open").id;
			const delivery = {
				type: "invoice.finalized",
				id: "923",
				provider: "sendy",
				submittedAt: 1767222002,
				status: "bounced" as const,
				detail: "Mailbox not found",
				deliveryAt: 1767222004,
			};
			const ids: string[] = [];
			const tracked = {
				...ctx,
				emailDeliveries: async (invoiceId: string) => {
					ids.push(invoiceId);
					return [{ ...delivery, recipient: "private@example.com" }];
				},
			};
			expect(await readInvoiceEmailDeliveries(ctx, id)).toBeNull();
			expect((await readInvoiceDetail(tracked, id)).emailTracking).toBe(true);
			const unknown = "in_00000000-0000-4000-8000-000000007300";
			expect(
				await rejection(() => readInvoiceEmailDeliveries(tracked, unknown)),
			).toMatchObject({ code: "unknown_invoice" });
			expect(ids).toEqual([]);
			expect(await readInvoiceEmailDeliveries(tracked, id)).toEqual([delivery]);
			expect(ids).toEqual([id]);
		});

		it("filters on status, customer and subscription", async () => {
			expect(ids(await list({ status: "OPEN" }))).toEqual([invoice("open").id]);
			expect(ids(await list({ status: "DRAFT" }))).toEqual([
				invoice("empty").id,
				invoice("send").id,
			]);
			expect(ids(await list({ customer: bob }))).toEqual([
				invoice("empty").id,
				invoice("voided").id,
			]);
			expect(ids(await list({ subscription: subscriptionId }))).toEqual([
				invoice("open").id,
			]);
		});

		it("walks every invoice once across pages", async () => {
			const first = await list({ limit: 3 });
			expect(first.hasMore).toBe(true);
			const second = await list({
				limit: 3,
				startingAfter: first.data[2]?.id,
			});
			expect(second.hasMore).toBe(false);
			expect([...ids(first), ...ids(second)]).toEqual([
				invoice("empty").id,
				invoice("voided").id,
				invoice("open").id,
				invoice("send").id,
			]);
		});

		it("finds one invoice by its exact number, in any case", async () => {
			const { number, id } = invoice("open");
			expect(ids(await list({ number }))).toEqual([id]);
			expect(ids(await list({ number: number.toLowerCase() }))).toEqual([id]);
			expect(await list({ number: "INV-00000000" })).toEqual({
				data: [],
				hasMore: false,
			});
			expect((await list({ number, status: "DRAFT" })).data).toEqual([]);
			expect((await list({ number, customer: bob })).data).toEqual([]);
			expect(ids(await list({ number, subscription: subscriptionId }))).toEqual(
				[id],
			);
		});

		it("details a draft with its lines in the order added and its totals", async () => {
			const detail = await readInvoiceDetail(ctx, invoice("send").id);

			expect(detail.invoice).toMatchObject({
				id: invoice("send").id,
				number: invoice("send").number,
				status: "DRAFT",
				collectionMethod: "SEND_INVOICE",
				customerId: ada,
				customerName: "Ada Lovelace",
				description: "Retainer",
				subscriptionId: null,
				subtotal: 25_000,
				tax: 3_200,
				discount: 0,
				total: 28_200,
				amountPaid: 0,
				amountDue: 28_200,
				daysUntilDue: 14,
				finalizedAt: null,
			});
			expect(
				Date.parse(detail.invoice.dueDate ?? "") -
					Date.parse(detail.invoice.createdAt),
			).toBe(14 * DAY_MS);
			expect(
				detail.lines.map((line) => [
					line.description,
					line.quantity,
					line.unitAmount,
					line.amount,
					line.taxAmount,
					line.priceId,
				]),
			).toEqual([
				["Consulting", 2, 10_000, 20_000, 3_200, priceId],
				["Setup", 1, 5_000, 5_000, 0, null],
			]);
			expect(detail.lines[0]?.id).toMatch(/^il_\d+$/);
			expect(detail.paymentIntents).toEqual([]);
			expect(detail.timeline.map((event) => event.type)).toContain(
				"invoice.created",
			);
		});

		it("details a finalized invoice with its intents newest first", async () => {
			const detail = await readInvoiceDetail(ctx, invoice("open").id);

			expect(detail.invoice).toMatchObject({
				status: "OPEN",
				subscriptionId,
				daysUntilDue: null,
				total: 7_500,
			});
			expect(detail.invoice.finalizedAt).toMatch(ISO);
			expect(detail.paymentIntents.map((intent) => intent.id)).toEqual([
				intents[1],
				intents[0],
			]);
			expect(detail.timeline.map((event) => event.type)).toEqual(
				expect.arrayContaining(["invoice.created", "invoice.finalized"]),
			);
			expect(detail).toMatchObject({
				transactions: [],
				receipts: [],
				testClock: null,
				raw: { id: rowId(invoice("open").id) },
			});
			expect(detail.updatedAt).toMatch(ISO);
		});

		it("rejects a malformed and a missing id as unknown_invoice", async () => {
			for (const id of [
				"in_nope",
				"in_00000000-0000-4000-8000-000000000000",
				invoice("open").number,
			]) {
				const failure = await rejection(() => readInvoiceDetail(ctx, id));
				expect(failure.code, id).toBe("unknown_invoice");
			}
		});

		it("names a soft-deleted customer's invoice alike in the list and the detail", async () => {
			const cleo = (
				await kit.internalAdapter.createCustomer({
					email: "cleo@example.com",
					first_name: "Cleo",
					last_name: "Patra",
				})
			).id;
			const created = await senly.$api.invoices.create({
				body: { customer_id: cleo, currency: "KES" },
			});
			await kit.internalAdapter.deleteCustomer(cleo);

			const listed = await list({ customer: cleo });
			const detail = await readInvoiceDetail(ctx, created.id);

			expect(listed.data.map((row) => row.customerName)).toEqual([
				"Cleo Patra",
			]);
			expect(detail.invoice.customerName).toBe("Cleo Patra");
		});
	},
);
