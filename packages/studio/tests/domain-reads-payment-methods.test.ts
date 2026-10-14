import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import type { DomainContext } from "../src/lanes/domain";
import { paymentMethodListQuerySchema } from "../src/lanes/domain/contract";
import type {
	PaymentMethodListQueryInput,
	PaymentMethodSummary,
} from "../src/lanes/domain/contract";
import {
	DOMAIN_ERROR_STATUS,
	StudioDomainError,
} from "../src/lanes/domain/errors";
import {
	readCustomerDetail,
	readPaymentMethodDetail,
	readPaymentMethods,
} from "../src/lanes/domain/read";

const skip = integrationUnavailableReason();

const uuid = (tail: string): string =>
	`00000000-0000-4000-8000-${tail.padStart(12, "0")}`;

const BASE = Date.parse("2026-09-14T12:00:00Z");
const MINUTE = 60_000;

type Owner = "ada" | "brian" | "carol" | null;

type SeedMethod = {
	id: string;
	owner: Owner;
	phone: string;
	isDefault: boolean;
	deleted: boolean;
	lastUsed: boolean;
};

// Ids ascend with created_at, as uuidv7 ids do, so "newest first" is one exact order.
const METHODS: SeedMethod[] = [
	{
		id: uuid("8001"),
		owner: "ada",
		phone: "+254712345678",
		isDefault: true,
		deleted: false,
		lastUsed: true,
	},
	{
		id: uuid("8002"),
		owner: "ada",
		phone: "+254733000111",
		isDefault: false,
		deleted: false,
		lastUsed: false,
	},
	{
		id: uuid("8003"),
		owner: "brian",
		phone: "+254712000222",
		isDefault: true,
		deleted: false,
		lastUsed: false,
	},
	{
		id: uuid("8004"),
		owner: null,
		phone: "+254799000333",
		isDefault: false,
		deleted: false,
		lastUsed: false,
	},
	{
		id: uuid("8005"),
		owner: null,
		phone: "+254712345678",
		isDefault: false,
		deleted: true,
		lastUsed: false,
	},
	{
		id: uuid("8006"),
		owner: "carol",
		phone: "+254700000003",
		isDefault: true,
		deleted: false,
		lastUsed: false,
	},
];

const pm = (n: number): string => `pm_${uuid(`800${n}`)}`;
const createdAt = (minutes: number): Date => new Date(BASE + minutes * MINUTE);

const PRODUCT = uuid("a001");
const PRICE = uuid("a002");
const SUB_LIVE = uuid("b001");
const SUB_CANCELED = uuid("b002");
const SUB_PAUSED = uuid("b003");
const SUB_OTHER = uuid("b004");
const ITEM = uuid("b101");
const INVOICE_OPEN = uuid("c001");
const INVOICE_DRAFT = uuid("c002");
const INVOICE_PAID = uuid("c003");
const EVENT_CREATED = uuid("e001");
const EVENT_UPDATED = uuid("e002");
const EVENT_OTHER = uuid("e003");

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

describe.skipIf(skip !== null)(
	"studio domain payment method reads (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let ctx: DomainContext;
		const customers: Record<Exclude<Owner, null>, string> = {
			ada: "",
			brian: "",
			carol: "",
		};
		let dana = "";

		const list = (query: PaymentMethodListQueryInput) =>
			readPaymentMethods(ctx, paymentMethodListQuerySchema.parse(query));
		const ids = (rows: PaymentMethodSummary[]): string[] =>
			rows.map((row) => row.id);
		const bare = (id: string): string => id.replace(/^[a-z]+_/, "");

		beforeAll(async () => {
			kit = await createTestDatabase();

			for (const [owner, customer] of [
				[
					"ada",
					{
						email: "ada@example.com",
						first_name: "Ada",
						last_name: "Lovelace",
					},
				],
				[
					"brian",
					{
						email: "brian@example.com",
						first_name: "Brian",
						last_name: "Kernighan",
					},
				],
				[
					"carol",
					{
						email: "carol@example.com",
						first_name: "Carol",
						last_name: "Shaw",
					},
				],
			] as const) {
				customers[owner] = (
					await kit.internalAdapter.createCustomer(customer)
				).id;
			}
			dana = (
				await kit.internalAdapter.createCustomer({
					email: "dana@example.com",
					first_name: "Dana",
				})
			).id;

			for (const [index, method] of METHODS.entries()) {
				await kit.pool.query(
					`insert into payment_methods
					 (id, customer_id, payment_provider, phone_number, is_default, last_used_at,
					  metadata, deleted, deleted_at, created_at, updated_at)
					 values ($1, $2, 'DARAJA', $3, $4, $5, $6::jsonb, $7, $8, $9, $10)`,
					[
						method.id,
						method.owner === null ? null : bare(customers[method.owner]),
						method.phone,
						method.isDefault,
						method.lastUsed ? createdAt(index + 10) : null,
						JSON.stringify({ label: `method ${index + 1}` }),
						method.deleted,
						method.deleted ? createdAt(index + 20) : null,
						createdAt(index + 1),
						createdAt(index + 1),
					],
				);
			}

			await kit.pool.query(
				`insert into products (id, name, normalized_name, updated_at)
				 values ($1, 'Growth', 'growth', now())`,
				[PRODUCT],
			);
			await kit.pool.query(
				`insert into prices
				 (id, product_id, unit_amount, type, billing_interval, billing_interval_count, updated_at)
				 values ($1, $2, 2500, 'RECURRING', 'MONTH', 1, now())`,
				[PRICE, PRODUCT],
			);

			for (const [n, subscription] of [
				{ id: SUB_LIVE, method: 1, status: "ACTIVE" },
				{ id: SUB_CANCELED, method: 1, status: "CANCELED" },
				{ id: SUB_PAUSED, method: 1, status: "PAUSED" },
				{ id: SUB_OTHER, method: 2, status: "ACTIVE" },
			].entries()) {
				await kit.pool.query(
					`insert into subscriptions
					 (id, customer_id, payment_method_id, status, current_period_start,
					  current_period_end, metadata, created_at, updated_at)
					 values ($1, $2, $3, $4, $5, $6, '{}', $5, now())`,
					[
						subscription.id,
						bare(customers.ada),
						bare(pm(subscription.method)),
						subscription.status,
						createdAt(30 + n),
						createdAt(30 + n + 60 * 24 * 30),
					],
				);
			}
			await kit.pool.query(
				`insert into subscription_items
				 (id, subscription_id, price_id, quantity, metadata, created_at, updated_at)
				 values ($1, $2, $3, 1, '{}', now(), now())`,
				[ITEM, SUB_LIVE, PRICE],
			);

			for (const [n, invoice] of [
				{ id: INVOICE_OPEN, number: "INV-PM-0001", status: "OPEN" },
				{ id: INVOICE_DRAFT, number: "INV-PM-0002", status: "DRAFT" },
				{ id: INVOICE_PAID, number: "INV-PM-0003", status: "PAID" },
			].entries()) {
				await kit.pool.query(
					`insert into invoices
					 (id, number, customer_id, payment_method_id, status, subtotal, total,
					  amount_due, currency, due_date, created_at, updated_at)
					 values ($1, $2, $3, $4, $5, 4000, 4000, 4000, 'KES', $6, $7, now())`,
					[
						invoice.id,
						invoice.number,
						bare(customers.ada),
						bare(pm(1)),
						invoice.status,
						invoice.status === "DRAFT" ? null : createdAt(40 + n + 60 * 24),
						createdAt(40 + n),
					],
				);
			}

			for (const [n, event] of [
				{ id: EVENT_CREATED, type: "payment_method.created", method: 1 },
				{ id: EVENT_UPDATED, type: "payment_method.updated", method: 1 },
				{ id: EVENT_OTHER, type: "payment_method.created", method: 2 },
			].entries()) {
				await kit.pool.query(
					`insert into events
					 (id, type, data, object_type, object_id, api_version, idempotency_key,
					  delivery_count, successful_deliveries, failed_deliveries, created_at)
					 values ($1, $2, '{}'::jsonb, 'payment_method', $3, '2026-08-27', $4, 0, 0, 0, $5)`,
					[
						event.id,
						event.type,
						bare(pm(event.method)),
						`pm-read-${n}`,
						createdAt(50 + n),
					],
				);
			}

			ctx = { adapter: kit.adapter, internalAdapter: kit.internalAdapter };
		}, 180_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		it("lists every live method newest first, and pages forward and back", async () => {
			const all = await list({});
			expect(ids(all.data)).toEqual([pm(6), pm(4), pm(3), pm(2), pm(1)]);
			expect(all.hasMore).toBe(false);

			const first = await list({ limit: 2 });
			expect(ids(first.data)).toEqual([pm(6), pm(4)]);
			expect(first.hasMore).toBe(true);
			const second = await list({ limit: 2, startingAfter: pm(4) });
			expect(ids(second.data)).toEqual([pm(3), pm(2)]);
			expect(second.hasMore).toBe(true);
			const third = await list({ limit: 2, startingAfter: pm(2) });
			expect(ids(third.data)).toEqual([pm(1)]);
			expect(third.hasMore).toBe(false);

			const back = await list({ limit: 2, endingBefore: pm(1) });
			expect(ids(back.data)).toEqual([pm(3), pm(2)]);
			expect(back.hasMore).toBe(true);
			const top = await list({ limit: 2, endingBefore: pm(3) });
			expect(ids(top.data)).toEqual([pm(6), pm(4)]);
			expect(top.hasMore).toBe(false);
		});

		it("filters by each state, with attached including the default", async () => {
			const defaults = await list({ state: "default" });
			expect(ids(defaults.data)).toEqual([pm(6), pm(3), pm(1)]);
			expect(defaults.data.every((row) => row.state === "default")).toBe(true);

			const attached = await list({ state: "attached" });
			expect(ids(attached.data)).toEqual([pm(6), pm(3), pm(2), pm(1)]);

			const detached = await list({ state: "detached" });
			expect(ids(detached.data)).toEqual([pm(4)]);
			expect(detached.data[0]?.state).toBe("detached");

			const deleted = await list({ state: "deleted" });
			expect(ids(deleted.data)).toEqual([pm(5)]);
			expect(deleted.data[0]?.state).toBe("deleted");
		});

		it("filters by customer, alone and with a state", async () => {
			const ada = await list({ customer: customers.ada });
			expect(ids(ada.data)).toEqual([pm(2), pm(1)]);
			expect(ada.data.map((row) => row.state)).toEqual(["attached", "default"]);

			const adaDefault = await list({
				customer: customers.ada,
				state: "default",
			});
			expect(ids(adaDefault.data)).toEqual([pm(1)]);

			const none = await list({ customer: dana });
			expect(none).toEqual({ data: [], hasMore: false });
		});

		it("finds a phone number however it is typed", async () => {
			for (const search of [
				"0712345678",
				"712345678",
				"254712345678",
				"+254712345678",
				"+254 712 345 678",
			]) {
				const page = await list({ search });
				expect(ids(page.data), search).toEqual([pm(1)]);
			}

			for (const search of ["0712", "712", "254712", "+254712"]) {
				const page = await list({ search });
				expect(ids(page.data), search).toEqual([pm(3), pm(1)]);
			}

			const deleted = await list({ search: "0712345678", state: "deleted" });
			expect(ids(deleted.data)).toEqual([pm(5)]);

			const scoped = await list({ search: "712", customer: customers.brian });
			expect(ids(scoped.data)).toEqual([pm(3)]);

			expect(await list({ search: "0799000334" })).toEqual({
				data: [],
				hasMore: false,
			});
			expect(await list({ search: "ada" })).toEqual({
				data: [],
				hasMore: false,
			});
		});

		it("pages a phone search newest first", async () => {
			const first = await list({ search: "+254", limit: 3 });
			expect(ids(first.data)).toEqual([pm(6), pm(4), pm(3)]);
			expect(first.hasMore).toBe(true);

			const second = await list({
				search: "+254",
				limit: 3,
				startingAfter: pm(3),
			});
			expect(ids(second.data)).toEqual([pm(2), pm(1)]);
			expect(second.hasMore).toBe(false);
		});

		it("maps a row with its prefixed links and its customer's name", async () => {
			const page = await list({});
			expect(page.data.find((row) => row.id === pm(1))).toEqual({
				id: pm(1),
				state: "default",
				provider: "DARAJA",
				phoneNumber: "+254712345678",
				customerId: customers.ada,
				customerName: "Ada Lovelace",
				lastUsedAt: createdAt(10).toISOString(),
				createdAt: createdAt(1).toISOString(),
			});

			const detached = page.data.find((row) => row.id === pm(4));
			expect(detached).toMatchObject({
				state: "detached",
				customerId: null,
				customerName: null,
				lastUsedAt: null,
			});
		});

		it("reads a method's live subscriptions, open invoices and events", async () => {
			const detail = await readPaymentMethodDetail(ctx, pm(1));

			expect(detail.paymentMethod).toMatchObject({
				id: pm(1),
				state: "default",
				customerName: "Ada Lovelace",
				metadata: { label: "method 1" },
				deletedAt: null,
				updatedAt: createdAt(1).toISOString(),
			});
			expect(detail.subscriptions).toEqual([
				{
					id: `sub_${SUB_PAUSED}`,
					status: "PAUSED",
					productName: null,
					currentPeriodEnd: createdAt(32 + 60 * 24 * 30).toISOString(),
				},
				{
					id: `sub_${SUB_LIVE}`,
					status: "ACTIVE",
					productName: "Growth",
					currentPeriodEnd: createdAt(30 + 60 * 24 * 30).toISOString(),
				},
			]);
			expect(detail.invoices).toEqual([
				{
					id: `in_${INVOICE_DRAFT}`,
					number: "INV-PM-0002",
					status: "DRAFT",
					amountDue: 4000,
					currency: "KES",
					dueDate: null,
				},
				{
					id: `in_${INVOICE_OPEN}`,
					number: "INV-PM-0001",
					status: "OPEN",
					amountDue: 4000,
					currency: "KES",
					dueDate: createdAt(40 + 60 * 24).toISOString(),
				},
			]);
			expect(detail.events.map((event) => event.id)).toEqual([
				`evt_${EVENT_UPDATED}`,
				`evt_${EVENT_CREATED}`,
			]);

			const other = await readPaymentMethodDetail(ctx, pm(2));
			expect(other.subscriptions.map((row) => row.id)).toEqual([
				`sub_${SUB_OTHER}`,
			]);
			expect(other.invoices).toEqual([]);
			expect(other.events.map((event) => event.id)).toEqual([
				`evt_${EVENT_OTHER}`,
			]);
		});

		it("opens a deleted method with its deletion time", async () => {
			const detail = await readPaymentMethodDetail(ctx, pm(5));
			expect(detail.paymentMethod).toMatchObject({
				id: pm(5),
				state: "deleted",
				customerId: null,
				deletedAt: createdAt(24).toISOString(),
			});
			expect(detail.subscriptions).toEqual([]);
			expect(detail.invoices).toEqual([]);
		});

		it("answers unknown_payment_method for a missing or malformed id", async () => {
			for (const id of [
				`pm_${uuid("8fff")}`,
				uuid("8001"),
				customers.ada,
				"pm_zzz",
			]) {
				const error = await rejection(() => readPaymentMethodDetail(ctx, id));
				expect(error.code, id).toBe("unknown_payment_method");
				expect(DOMAIN_ERROR_STATUS[error.code]).toBe(404);
			}
		});

		it("lists a customer's live methods on its detail, default first", async () => {
			const ada = await readCustomerDetail(ctx, customers.ada);
			expect(ada.paymentMethods).toEqual([
				{
					id: pm(1),
					phoneNumber: "+254712345678",
					provider: "DARAJA",
					isDefault: true,
					lastUsedAt: createdAt(10).toISOString(),
					createdAt: createdAt(1).toISOString(),
				},
				{
					id: pm(2),
					phoneNumber: "+254733000111",
					provider: "DARAJA",
					isDefault: false,
					lastUsedAt: null,
					createdAt: createdAt(2).toISOString(),
				},
			]);

			const brian = await readCustomerDetail(ctx, customers.brian);
			expect(brian.paymentMethods.map((row) => row.id)).toEqual([pm(3)]);

			expect((await readCustomerDetail(ctx, dana)).paymentMethods).toEqual([]);
		});
	},
);
