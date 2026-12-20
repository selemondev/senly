import { setDefaultTimeout } from "bun:test";

import { CollectionMethod, Currency, InvoiceStatus } from "@senly/shared";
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

import { stripPrefix } from "@/core/db/utils";
import { handleInvoiceDunningSweep } from "@/core/queue/workers/invoices";
import { createRuntimeEvents } from "@/core/runtime/events";
import { DEFAULT_DUNNING_CONFIG } from "@/core/subscriptions/retry-policy";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const START = new Date("2026-03-27T09:00:00.000Z");

interface SentReminder {
	invoiceId: string;
	stage: string;
}

const seededRandom = (seed: number) => {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
	};
};

describe.skipIf(skip !== null)(
	"invoice dunning sweep under volume (real PostgreSQL)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;
		let context: PaymentContext;
		let reminders: SentReminder[];
		let queues: InternalQueues;

		beforeAll(async () => {
			kit = await createTestDatabase();
			context = partialFake<PaymentContext>({
				options: { version: DEFAULT_VERSION },
				dunning: DEFAULT_DUNNING_CONFIG,
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: createRuntimeEvents(),
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
					set: () => {},
					logWarning: () => {},
					flush: async () => {},
				},
			});
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			await kit.internalAdapter.ensureInvoiceNumberSequence();
			vi.useFakeTimers({ toFake: ["Date"] });
			vi.setSystemTime(START);
			reminders = [];
			const jobIds = new Set<string>();
			queues = partialFake<InternalQueues>({
				email: {
					add: async (
						_name: string,
						data: { data: { invoice_id: string; stage: string } },
						opts?: { jobId?: string },
					) => {
						if (opts?.jobId && jobIds.has(opts.jobId)) return {};
						if (opts?.jobId) jobIds.add(opts.jobId);
						reminders.push({
							invoiceId: stripPrefix(data.data.invoice_id),
							stage: data.data.stage,
						});
						return {};
					},
				},
			});
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		const seedCustomers = (count: number) =>
			Promise.all(
				Array.from({ length: count }, (_, index) =>
					kit.internalAdapter.createCustomer({
						email: `dunning-${index}@example.com`,
						first_name: "Wanjiru",
						phone_number: `+2547${String(index).padStart(8, "0")}`,
					}),
				),
			);

		const seedInvoice = async (customerId: string, dueDate: Date) => {
			const draft = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customerId,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 30,
			});
			await kit.internalAdapter.createInvoiceItem({
				invoice_id: draft.id,
				description: "Retainer",
				quantity: 1,
				unit_amount: 25_000,
				currency: Currency.KES,
			});
			const invoice = await kit.internalAdapter.finalizeInvoice(draft.id);
			if (!invoice) throw new Error("finalize returned nothing");
			const id = stripPrefix(invoice.id);
			await kit.pool.query(
				"update invoices set due_date = $2, customer_email = c.email from customers c where invoices.id = $1 and c.id = invoices.customer_id",
				[id, dueDate],
			);
			return id;
		};

		const cloneInvoice = async (templateId: string, count: number) => {
			const { rows } = await kit.pool.query<{ id: string }>(
				`insert into invoices
				 select (jsonb_populate_record(null::invoices, to_jsonb(i) || jsonb_build_object(
				          'id', gen_random_uuid(),
				          'number', 'INV-' || upper(substr(md5(random()::text), 1, 12)),
				          'payment_token', 'pay_' || gen_random_uuid()))).*
				   from invoices i, generate_series(1, $2)
				  where i.id = $1
				 returning id`,
				[templateId, count],
			);
			return [templateId, ...rows.map((row) => row.id)];
		};

		const sweep = () =>
			handleInvoiceDunningSweep(
				context,
				kit.internalAdapter,
				queues,
				kit.adapter,
				DEFAULT_VERSION,
			);

		test("reminds every invoice whose stage is due when more than a batch of older invoices are waiting", async () => {
			const [customer] = await seedCustomers(1);
			const waiting = await cloneInvoice(
				await seedInvoice(customer!.id, new Date(START.getTime() - DAY_MS)),
				99,
			);
			await kit.pool.query(
				"update invoices set attempt_count = 2, next_payment_attempt = $2 where id = any($1)",
				[waiting, new Date(START.getTime() + 2 * DAY_MS)],
			);
			const fresh = await cloneInvoice(
				await seedInvoice(customer!.id, new Date(START.getTime() + DAY_MS)),
				49,
			);
			const result = await sweep();

			const remindedFresh = new Set(
				reminders
					.filter((reminder) => reminder.stage === "upcoming")
					.map((reminder) => reminder.invoiceId),
			);
			expect({ reminded: result.reminded, fresh: remindedFresh.size }).toEqual({
				reminded: 50,
				fresh: 50,
			});
			expect(fresh.every((id) => remindedFresh.has(id))).toBe(true);
		});

		test("sends a reminder for each of a customer's invoices that reach a stage in the same sweep", async () => {
			const [customer] = await seedCustomers(1);
			const dueDate = new Date(START.getTime() + DAY_MS);
			const ids = await Promise.all([
				seedInvoice(customer!.id, dueDate),
				seedInvoice(customer!.id, dueDate),
				seedInvoice(customer!.id, dueDate),
			]);

			await sweep();

			expect(reminders.map((reminder) => reminder.invoiceId).sort()).toEqual(
				[...ids].sort(),
			);
		});

		test("over two weeks every invoice gets each reminder once, in order, before it is written off", async () => {
			const random = seededRandom(20_261_011);
			const customers = await seedCustomers(4);
			const invoiceIds = (
				await Promise.all(
					customers.map(async (customer) =>
						cloneInvoice(await seedInvoice(customer.id, START), 9),
					),
				)
			).flat();
			await kit.pool.query(
				"update invoices set due_date = v.due from unnest($1::uuid[], $2::timestamptz[]) as v(id, due) where invoices.id = v.id",
				[
					invoiceIds,
					invoiceIds.map(
						() =>
							new Date(
								START.getTime() +
									(72 + Math.floor(random() * 4 * 24)) * HOUR_MS,
							),
					),
				],
			);

			for (let hour = 0; hour <= 15 * 24; hour += 12) {
				vi.setSystemTime(new Date(START.getTime() + hour * HOUR_MS));
				await sweep();
			}

			const stagesByInvoice = new Map<string, string[]>();
			for (const reminder of reminders) {
				const stages = stagesByInvoice.get(reminder.invoiceId) ?? [];
				stages.push(reminder.stage);
				stagesByInvoice.set(reminder.invoiceId, stages);
			}
			const wrong = invoiceIds.filter(
				(id) =>
					(stagesByInvoice.get(id) ?? []).join(",") !== "upcoming,due,overdue",
			);
			expect(wrong).toEqual([]);

			const { rows } = await kit.pool.query<{ status: string; n: string }>(
				"select status, count(*)::text as n from invoices group by status",
			);
			expect(rows).toEqual([
				{ status: InvoiceStatus.UNCOLLECTIBLE, n: String(invoiceIds.length) },
			]);
		});
	},
);
