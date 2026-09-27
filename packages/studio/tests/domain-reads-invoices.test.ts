import { createSenly } from "@senly/core";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
/**
 * The invoice reads against a real instance. Invoices and lines are written
 * through `senly.$api`, so numbers, totals, line VAT and event rows are the
 * SDK's own. The lane's part is the filters, the exact-number search, the
 * name it reads from the customer row, the line order and the ISO edge.
 */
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
import { StudioDomainError } from "../src/lanes/domain/errors";
import { readInvoiceDetail, readInvoices } from "../src/lanes/domain/read";
import type { DomainContext } from "../src/lanes/domain/read";

const skip = integrationUnavailableReason() ?? redisUnavailableReason();

const DAY_MS = 24 * 60 * 60 * 1000;
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

/** One `$api` callable as the suite invokes it. */
type Callable = (context: {
	body?: unknown;
	params?: Record<string, string>;
}) => Promise<unknown>;

type Created = { id: string; number: string };

/** Assert the read rejected, and hand back the error for code assertions. */
const rejection = async (
	run: () => Promise<unknown>,
): Promise<StudioDomainError> => {
	try {
		await run();
	} catch (error) {
		if (error instanceof StudioDomainError) return error;
		throw error;
	}
	throw new Error("expected the read to reject, but it resolved");
};

/** The columns hold the bare uuid, not the prefixed public id. */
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
				products: { create: Callable };
				invoices: { create: Callable; finalize: Callable; void: Callable };
				invoiceItems: { create: Callable };
			};
			$queues: Promise<Record<string, { close(): Promise<void> }> | undefined>;
		};
		let ctx: DomainContext;
		let ada = "";
		let bob = "";
		let subscriptionId = "";
		let priceId = "";
		/** The seeded invoices by role, oldest first: send, open, voided, empty. */
		const invoices: Record<string, Created> = {};
		/** The open invoice's payment intents, oldest first. */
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

			// The same two switches launchStudio sets before importing the
			// app module: studio mode skips schedulers and env validation.
			process.env.SENLY_STUDIO = "1";
			process.env.NODE_ENV = "development";
			client = new Redis({ host: cache.host, port: cache.port });

			// SAFETY: the instance's public type is `Payment`, which studio
			// never imports; the suite reaches its members structurally.
			senly = createSenly({
				appName: "studio-invoice-reads-test",
				baseURL: "http://127.0.0.1:4983",
				secret: "studio-invoice-reads-test-secret",
				database: kit.pool,
				// SAFETY: bridge ioredis' overloaded signatures onto the
				// adapter's structural client surface, as the core suites do.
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
			// `first_name` is NOT NULL; left empty, the name falls back to the
			// email's local part.
			bob = (
				await kit.internalAdapter.createCustomer({
					email: "bob@example.com",
					first_name: "",
				})
			).id;

			const product = (await senly.$api.products.create({
				body: {
					name: "Consulting",
					tax: 16,
					default_price_data: { unit_amount: 10_000 },
				},
			})) as { default_price: { id: string } };
			priceId = product.default_price.id;

			const create = async (role: string, body: Record<string, unknown>) => {
				invoices[role] = (await senly.$api.invoices.create({
					body,
				})) as Created;
				return invoice(role).id;
			};
			// `$api` validates the body but hands the handler the raw one, so
			// schema defaults such as `quantity: 1` never apply here.
			const line = (invoiceId: string, body: Record<string, unknown>) =>
				senly.$api.invoiceItems.create({
					body: { invoice_id: invoiceId, quantity: 1, ...body },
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
			await finalize(open);

			const voided = await create("voided", { customer_id: bob });
			await line(voided, {
				description: "Cancelled order",
				unit_amount: 1_000,
			});
			await finalize(voided);
			await senly.$api.invoices.void({ params: { id: voided }, body: {} });

			await create("empty", { customer_id: bob });

			// The filter only needs the column. Linking through the api would
			// need a whole subscription with items.
			const subscription = await kit.pool.query<{ id: string }>(
				`insert into subscriptions
				 (id, customer_id, status, current_period_start, current_period_end, updated_at)
				 values (gen_random_uuid(), $1, 'ACTIVE', now(), now() + interval '30 days', now())
				 returning id`,
				[rowId(ada)],
			);
			subscriptionId = `sub_${subscription.rows[0]?.id ?? ""}`;
			await kit.pool.query(
				`update invoices set subscription_id = $1 where id = $2`,
				[rowId(subscriptionId), rowId(open)],
			);

			// Only `invoices.pay` creates an invoice's intent, and it sends an
			// M-Pesa push, so the rows are inserted as that writer leaves them:
			// a failed attempt, then the retry. An invoice holds at most one
			// non-terminal intent (`payment_intent_open_invoice_idx`).
			for (const [hoursAgo, status] of [
				[2, "FAILED"],
				[1, "REQUIRES_CONFIRMATION"],
			] as const) {
				const inserted = await kit.pool.query<{ id: string }>(
					`insert into payment_intents
					 (id, customer_id, invoice_id, amount, currency, phone_number,
					  payment_provider, status, created_at, updated_at)
					 values (gen_random_uuid(), $1, $2, 7500, 'KES', '+254700000001',
					  'DARAJA', $4, now() - make_interval(hours => $3), now())
					 returning id`,
					[rowId(ada), rowId(open), hoursAgo, status],
				);
				intents.push(`pi_${inserted.rows[0]?.id ?? ""}`);
			}
		}, 240_000);

		afterAll(async () => {
			// BullMQ queues hold ioredis connections; close them or the suite
			// hangs after the last assertion.
			const queues = await senly?.$queues;
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			client?.disconnect();
			await cache?.teardown();
			await kit?.teardown();
		});

		it("lists newest first, naming each customer from its own row", async () => {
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
				collectionMethod: "CHARGE_AUTOMATICALLY",
				currency: "KES",
				total: 7_500,
				amountDue: 7_500,
				dueDate: null,
			});
			expect(page.data[3]?.createdAt).toMatch(ISO);

			// The api leaves the snapshot column empty, so the name above can
			// only have come from the customer row.
			const snapshot = await kit.pool.query<{ customer_name: string | null }>(
				`select customer_name from invoices where id = $1`,
				[rowId(invoice("send").id)],
			);
			expect(snapshot.rows).toEqual([{ customer_name: null }]);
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
			// The list's other filters still apply to the one row.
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
			const created = (await senly.$api.invoices.create({
				body: { customer_id: cleo },
			})) as Created;
			await kit.internalAdapter.deleteCustomer(cleo);

			const listed = await list({ number: created.number });
			const detail = await readInvoiceDetail(ctx, created.id);

			expect(listed.data.map((row) => row.customerName)).toEqual([
				"Cleo Patra",
			]);
			expect(detail.invoice.customerName).toBe("Cleo Patra");
		});
	},
);
