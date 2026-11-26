import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import type { DomainContext } from "../src/lanes/domain";
import { decodeRelatedQuery } from "../src/lanes/domain/related/contract";
import type { RelatedKey } from "../src/lanes/domain/related/contract";
import { readRelated } from "../src/lanes/domain/related/read";
import { MPESA_REGISTRY } from "./support/payment-registry";

const skip = integrationUnavailableReason();

const MINUTE = 60_000;
const BASE = Date.parse("2026-09-14T12:00:00Z");
const sid = (kind: number, n: number): string =>
	`00000000-0000-4000-${kind.toString(16).padStart(4, "0")}-${n.toString(16).padStart(12, "0")}`;

const KIND = {
	invoice: 1,
	intent: 2,
	transaction: 3,
	creditNote: 4,
	payout: 5,
	method: 6,
	event: 7,
	benefit: 8,
	grant: 9,
	session: 10,
	product: 11,
	price: 12,
	subscription: 13,
	item: 14,
} as const;

const INVOICES = 130;

describe.skipIf(skip !== null)(
	"studio customer related reads (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let ctx: DomainContext;
		let ada: string;
		let bob: string;

		const bare = (id: string): string => id.slice("cus_".length);
		const read = <K extends RelatedKey>(
			key: K,
			parent: string,
			params = "",
		) => {
			const decoded = decodeRelatedQuery(key, new URLSearchParams(params));
			if (!decoded.ok) throw new Error(decoded.issue.message);
			return readRelated(ctx, key, parent, decoded.query, new Date(BASE));
		};
		const ids = (page: { data: Array<{ id: string }> }): string[] =>
			page.data.map((row) => row.id);

		beforeAll(async () => {
			kit = await createTestDatabase();
			ada = (
				await kit.internalAdapter.createCustomer({
					email: "ada@example.com",
					first_name: "Ada",
					last_name: "Lovelace",
					phone_number: "+254700000001",
				})
			).id;
			bob = (
				await kit.internalAdapter.createCustomer({
					email: "bob@example.com",
					first_name: "Bob",
					last_name: "Shaw",
					phone_number: "+254700000002",
				})
			).id;
			const at = (minutes: number): Date => new Date(BASE + minutes * MINUTE);

			await kit.pool.query(
				`insert into invoices
				 (id, number, customer_id, status, subtotal, total, amount_due, currency,
				  due_date, created_at, updated_at)
				 select ($1 || lpad(to_hex(i), 12, '0'))::uuid,
				        'INV-' || lpad(i::text, 4, '0'), $2,
				        (case when i % 2 = 0 then 'OPEN' else 'PAID' end)::invoice_status,
				        i * 100, i * 100, i * 100, 'KES',
				        $3::timestamptz + make_interval(days => i),
				        $3::timestamptz + make_interval(mins => i), now()
				 from generate_series(1, $4::int) as i`,
				[
					`00000000-0000-4000-${KIND.invoice.toString(16).padStart(4, "0")}-`,
					bare(ada),
					at(0),
					INVOICES,
				],
			);
			for (let n = 1; n <= 3; n += 1) {
				await kit.pool.query(
					`insert into invoices (id, number, customer_id, status, subtotal, total, amount_due, currency, created_at, updated_at)
					 values ($1, $2, $3, 'OPEN', 500, 500, 500, 'KES', $4, now())`,
					[sid(KIND.invoice, 1000 + n), `INV-B-000${n}`, bare(bob), at(n)],
				);
			}

			const intents = [
				["SUCCEEDED", 100, "+254700000001"],
				["FAILED", 200, "+254700000009"],
				["PROCESSING", 300, "+254700000001"],
			] as const;
			for (const [index, [status, amount, phone]] of intents.entries()) {
				const intent = sid(KIND.intent, index + 1);
				await kit.pool.query(
					`insert into payment_intents
					 (id, customer_id, amount, currency, status, completed_at, created_at, updated_at)
					 values ($1, $2, $3, 'KES', $4::payment_intent_status, case when $4::payment_intent_status = 'SUCCEEDED' then $5::timestamptz end, $5::timestamptz, now())`,
					[intent, bare(ada), amount, status, at(index)],
				);
				await kit.pool.query(
					`insert into payment_attempts
					 (id, payment_intent_id, provider, network, account, flow, status,
					  payer_type, payer_identifier, amount, currency,
					  asset_id, asset_symbol, asset_decimals, asset_unit, asset_amount,
					  created_at, updated_at)
					 values ($1, $1, 'DARAJA', 'mpesa', '174379', 'PUSH_PROMPT',
					  case when $2 = 'SUCCEEDED' then 'SUCCEEDED'::payment_attempt_status
					       when $2 = 'PROCESSING' then 'PENDING'::payment_attempt_status
					       else 'FAILED'::payment_attempt_status end,
					  'phone', $3, $4::bigint, 'KES', 'KES', 'KES', 2, 'KES', $4::bigint::numeric, $5::timestamptz, now())`,
					[intent, status, phone, amount, at(index)],
				);
				await kit.pool.query(
					`update payment_intents set latest_attempt_id = $1 where id = $1`,
					[intent],
				);
				await kit.pool.query(
					`insert into transactions
					 (id, customer_id, payment_intent_id, amount, currency, type, status,
					  provider, provider_reference, created_at, updated_at)
					 values ($1, $2, $3, $4, 'KES', $5, $6, 'DARAJA', $7, $8, now())`,
					[
						sid(KIND.transaction, index + 1),
						bare(ada),
						intent,
						amount,
						index === 2 ? "REFUND" : "PAYMENT",
						index === 1 ? "FAILED" : "COMPLETED",
						`REF-ADA-${index + 1}`,
						at(index),
					],
				);
			}
			await kit.pool.query(
				`insert into payment_intents
				 (id, customer_id, amount, currency, status, metadata, completed_at, created_at, updated_at)
				 values ($1, $2, 900, 'KES', 'SUCCEEDED', '{"_senly_phone_number":"+254700000099"}'::jsonb, $3, $3, now())`,
				[sid(KIND.intent, 99), bare(bob), at(0)],
			);

			for (const [index, [status, outcome]] of [
				["ISSUED", "REFUND"],
				["VOID", "CUSTOMER_BALANCE"],
			].entries()) {
				await kit.pool.query(
					`insert into credit_notes
					 (id, number, invoice_id, customer_id, status, outcome, amount, tax, currency, memo, created_at, updated_at)
					 values ($1, $2, $3, $4, $5::credit_note_status, $6::credit_note_outcome, $7, 0, 'KES', $8, $9, now())`,
					[
						sid(KIND.creditNote, index + 1),
						`CN-000${index + 1}`,
						sid(KIND.invoice, index + 1),
						bare(ada),
						status,
						outcome,
						1000 * (index + 1),
						index === 0 ? "Goodwill" : "Duplicate",
						at(index),
					],
				);
			}

			for (const [index, [status, amount]] of [
				["SUCCEEDED", 5000],
				["FAILED", 7000],
			].entries()) {
				await kit.pool.query(
					`insert into payouts
					 (id, customer_id, amount, currency, status, provider, recipient_identifier,
					  originator_conversation_id, succeeded_at, failed_at, created_at, updated_at)
					 values ($1, $2, $3, 'KES', $4::payout_status, 'DARAJA', '+254700000001', $5,
					  case when $4::payout_status = 'SUCCEEDED' then $6::timestamptz end,
					  case when $4::payout_status = 'FAILED' then $6::timestamptz end,
					  $6::timestamptz, now())`,
					[
						sid(KIND.payout, index + 1),
						bare(ada),
						amount,
						status,
						`orig-${index + 1}`,
						at(index),
					],
				);
			}

			for (const [index, [phone, deleted]] of [
				["+254700000011", false],
				["+254700000012", false],
				["+254700000013", true],
			].entries()) {
				await kit.pool.query(
					`insert into payment_methods
					 (id, customer_id, payment_provider, payer_type, payer_identifier, is_default, deleted, created_at, updated_at)
					 values ($1, $2, 'DARAJA', 'phone', $3, $4, $5, $6, now())`,
					[
						sid(KIND.method, index + 1),
						bare(ada),
						phone,
						index === 0,
						deleted,
						at(index),
					],
				);
			}

			for (let n = 1; n <= 4; n += 1) {
				await kit.pool.query(
					`insert into events (id, type, data, object_type, object_id, api_version, idempotency_key, created_at)
					 values ($1, $2, '{}'::jsonb, 'customer', $3, '2026-01-01', $4, $5)`,
					[
						sid(KIND.event, n),
						n % 2 === 0 ? "customer.updated" : "customer.created",
						bare(ada),
						`evt-ada-${n}`,
						at(n),
					],
				);
			}
			await kit.pool.query(
				`insert into events (id, type, data, object_type, object_id, api_version, idempotency_key, created_at)
				 values ($1, 'customer.created', '{}'::jsonb, 'customer', $2, '2026-01-01', 'evt-bob-1', $3)`,
				[sid(KIND.event, 50), bare(bob), at(0)],
			);

			for (const [index, status] of [
				"GRANTED",
				"PENDING",
				"REVOKED",
			].entries()) {
				await kit.pool.query(
					`insert into benefits (id, type, name, slug, created_at, updated_at)
					 values ($1, 'CUSTOM', $2, $3, now(), now())`,
					[
						sid(KIND.benefit, index + 1),
						`Perk ${index + 1}`,
						`perk-${index + 1}`,
					],
				);
				await kit.pool.query(
					`insert into benefit_grants
					 (id, benefit_id, customer_id, status, granted_at, revoked_at, created_at, updated_at)
					 values ($1, $2, $3, $4::benefit_grant_status, $5::timestamptz,
					  case when $4::benefit_grant_status = 'REVOKED' then $5::timestamptz end, $5::timestamptz, now())`,
					[
						sid(KIND.grant, index + 1),
						sid(KIND.benefit, index + 1),
						bare(ada),
						status,
						at(index),
					],
				);
			}

			await kit.pool.query(
				`insert into products (id, name, normalized_name, created_at, updated_at)
				 values ($1, 'Pro', 'pro', now(), now())`,
				[sid(KIND.product, 1)],
			);
			await kit.pool.query(
				`insert into prices (id, product_id, unit_amount, currency, type, model, active, created_at, updated_at)
				 values ($1, $2, 1000, 'KES', 'ONE_TIME', 'FLAT', true, now(), now())`,
				[sid(KIND.price, 1), sid(KIND.product, 1)],
			);
			for (const [index, status] of ["OPEN", "COMPLETE", "EXPIRED"].entries()) {
				await kit.pool.query(
					`insert into checkout_sessions
					 (currency, id, customer_id, customer_email, mode, status, expires_at, completed_at, created_at, updated_at)
					 values ('KES', $1, $2, $3, 'PAYMENT', $4::checkout_session_status, $5,
					  case when $4::checkout_session_status = 'COMPLETE' then $6::timestamptz end, $6, now())`,
					[
						sid(KIND.session, index + 1),
						bare(ada),
						index === 0 ? "ada@example.com" : "billing@ada.example",
						status,
						at(60 + index),
						at(index),
					],
				);
				await kit.pool.query(
					`insert into checkout_session_line_items (session_id, price_id, quantity)
					 values ($1, $2, 1)`,
					[sid(KIND.session, index + 1), sid(KIND.price, 1)],
				);
			}

			for (const [index, status] of [
				"ACTIVE",
				"CANCELED",
				"TRIALING",
			].entries()) {
				await kit.pool.query(
					`insert into subscriptions
					 (currency, id, customer_id, status, current_period_start, current_period_end, created_at, updated_at)
					 values ('KES', $1, $2, $3::subscription_status_type, $4, $5, $4, now())`,
					[
						sid(KIND.subscription, index + 1),
						bare(ada),
						status,
						at(index),
						at(1000 - index * 100),
					],
				);
				await kit.pool.query(
					`insert into subscription_items (id, subscription_id, price_id, quantity, created_at, updated_at)
					 values ($1, $2, $3, 1, now(), now())`,
					[
						sid(KIND.item, index + 1),
						sid(KIND.subscription, index + 1),
						sid(KIND.price, 1),
					],
				);
			}

			ctx = {
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				paymentRegistry: MPESA_REGISTRY,
			};
		}, 180_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		it("pages 130 invoices with no gaps or duplicates and a stable total", async () => {
			const first = await read("customers.invoices", ada, "limit=100");
			expect(first.total).toBe(INVOICES);
			expect(first.hasMore).toBe(true);
			expect(first.data).toHaveLength(100);
			expect(first.data[0]?.number).toBe("INV-0130");

			const second = await read(
				"customers.invoices",
				ada,
				"limit=100&offset=100",
			);
			expect(second.total).toBe(INVOICES);
			expect(second.hasMore).toBe(false);
			expect(second.data).toHaveLength(30);
			expect(second.data.at(-1)?.number).toBe("INV-0001");

			const all = [...ids(first), ...ids(second)];
			expect(new Set(all).size).toBe(INVOICES);
		});

		it("answers an offset past the end with an empty page and the total", async () => {
			const page = await read("customers.invoices", ada, "limit=25&offset=500");
			expect(page).toEqual({ data: [], hasMore: false, total: INVOICES });
		});

		it("never returns another customer's rows", async () => {
			const page = await read("customers.invoices", bob);
			expect(page.total).toBe(3);
			expect(page.data.map((row) => row.number)).toEqual([
				"INV-B-0003",
				"INV-B-0002",
				"INV-B-0001",
			]);
		});

		it("sorts both ways on a column and breaks ties by id", async () => {
			const asc = await read(
				"customers.invoices",
				ada,
				"limit=3&sort=total&order=asc",
			);
			expect(asc.data.map((row) => row.number)).toEqual([
				"INV-0001",
				"INV-0002",
				"INV-0003",
			]);
			const desc = await read(
				"customers.invoices",
				ada,
				"limit=3&sort=amountDue&order=desc",
			);
			expect(desc.data.map((row) => row.number)).toEqual([
				"INV-0130",
				"INV-0129",
				"INV-0128",
			]);
			const byStatus = await read(
				"customers.invoices",
				ada,
				"limit=100&sort=status&order=asc",
			);
			const second = await read(
				"customers.invoices",
				ada,
				"limit=100&offset=100&sort=status&order=asc",
			);
			expect(new Set([...ids(byStatus), ...ids(second)]).size).toBe(INVOICES);
		});

		it("filters by status and counts only the matches", async () => {
			const open = await read(
				"customers.invoices",
				ada,
				"status=OPEN&limit=100",
			);
			expect(open.total).toBe(65);
			expect(open.data.every((row) => row.status === "OPEN")).toBe(true);
			const none = await read("customers.invoices", ada, "status=VOID");
			expect(none).toEqual({ data: [], hasMore: false, total: 0 });
		});

		it("searches the number in any letter case and the id exactly", async () => {
			expect(ids(await read("customers.invoices", ada, "q=INV-0042"))).toEqual([
				`in_${sid(KIND.invoice, 42)}`,
			]);
			expect((await read("customers.invoices", ada, "q=inv-0042")).total).toBe(
				1,
			);
			expect(
				(await read("customers.invoices", ada, `q=in_${sid(KIND.invoice, 7)}`))
					.total,
			).toBe(1);
			expect((await read("customers.invoices", ada, "q=INV-01")).total).toBe(
				31,
			);
			expect((await read("customers.invoices", ada, "q=%25")).total).toBe(0);
			expect((await read("customers.invoices", ada, "q=INV-B")).total).toBe(0);
		});

		it("reads payment intents with a status filter, an amount sort and a phone search", async () => {
			const all = await read("customers.payment-intents", ada);
			expect(all.total).toBe(3);
			expect(all.data.map((row) => row.amount)).toEqual([300, 200, 100]);
			expect(
				(await read("customers.payment-intents", ada, "status=FAILED")).total,
			).toBe(1);
			const asc = await read(
				"customers.payment-intents",
				ada,
				"sort=amount&order=asc",
			);
			expect(asc.data.map((row) => row.amount)).toEqual([100, 200, 300]);
			expect(
				(await read("customers.payment-intents", ada, "q=254700000009")).total,
			).toBe(1);
			expect(
				ids(await read("customers.payment-intents", bob, "q=254700000099")),
			).toEqual([`pi_${sid(KIND.intent, 99)}`]);
		});

		it("reads transactions with status and type filters", async () => {
			expect((await read("customers.transactions", ada)).total).toBe(3);
			expect(
				(await read("customers.transactions", ada, "type=REFUND")).total,
			).toBe(1);
			expect(
				(
					await read(
						"customers.transactions",
						ada,
						"status=COMPLETED&type=PAYMENT",
					)
				).total,
			).toBe(1);
			expect(
				(await read("customers.transactions", ada, "q=REF-ADA-2")).total,
			).toBe(1);
		});

		it("reads credit notes, payouts and checkout sessions with their filters", async () => {
			expect((await read("customers.credit-notes", ada)).total).toBe(2);
			expect(
				(await read("customers.credit-notes", ada, "outcome=REFUND")).total,
			).toBe(1);
			expect((await read("customers.credit-notes", ada, "q=dupl")).total).toBe(
				1,
			);
			expect(
				(await read("customers.credit-notes", ada, "q=Duplicate")).total,
			).toBe(1);
			expect(
				(await read("customers.payouts", ada, "status=FAILED")).data,
			).toHaveLength(1);
			const sessions = await read(
				"customers.checkout-sessions",
				ada,
				"sort=expiresAt&order=asc",
			);
			expect(sessions.data.map((row) => row.status)).toEqual([
				"OPEN",
				"COMPLETE",
				"EXPIRED",
			]);
			expect(
				(await read("customers.checkout-sessions", ada, "q=billing@")).total,
			).toBe(2);
		});

		it("lists live payment methods only", async () => {
			const methods = await read("customers.payment-methods", ada);
			expect(methods.total).toBe(2);
			expect(
				(await read("customers.payment-methods", ada, "q=254700000012")).total,
			).toBe(1);
		});

		it("lists the customer's events, benefit grants and subscriptions", async () => {
			const events = await read("customers.events", ada);
			expect(events.total).toBe(4);
			expect(events.data[0]?.id).toBe(`evt_${sid(KIND.event, 4)}`);
			expect((await read("customers.events", ada, "q=updated")).total).toBe(2);
			expect(
				(await read("customers.events", ada, "sort=type&order=asc&limit=1"))
					.data[0]?.type,
			).toBe("customer.created");
			expect(
				(await read("customers.benefit-grants", ada, "status=GRANTED")).total,
			).toBe(1);
			const subscriptions = await read(
				"customers.subscriptions",
				ada,
				"sort=periodEnd&order=asc",
			);
			expect(subscriptions.data.map((row) => row.status)).toEqual([
				"TRIALING",
				"CANCELED",
				"ACTIVE",
			]);
			expect(
				(await read("customers.subscriptions", ada, "status=ACTIVE")).total,
			).toBe(1);
		});

		it("answers unknown_customer for a malformed parent id", async () => {
			await expect(
				read("customers.invoices", "cus_nope"),
			).rejects.toMatchObject({
				code: "unknown_customer",
			});
		});
	},
);
