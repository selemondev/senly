import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import type { DomainContext } from "../src/lanes/domain";
import type { RelatedKey } from "../src/lanes/domain/related/contract";
import { decodeRelatedQuery } from "../src/lanes/domain/related/contract";
import { readRelated } from "../src/lanes/domain/related/read";
import { MPESA_REGISTRY } from "./support/payment-registry";

const skip = integrationUnavailableReason();

const uid = (group: string, n: number): string =>
	`${group.padEnd(8, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`;

const BASE = Date.parse("2026-09-14T12:00:00Z");
const MINUTE = 60_000;
const at = (minutes: number): Date => new Date(BASE + minutes * MINUTE);

const INV1 = uid("a0", 1);
const INV2 = uid("a0", 2);
const INV3 = uid("a0", 3);
const INV_NOISE = uid("a0", 4);
const IA = uid("b0", 1);
const IB = uid("b0", 2);
const IC = uid("b0", 3);
const ID = uid("b0", 4);
const TA1 = uid("c0", 1);
const TA2 = uid("c0", 2);
const TB = uid("c0", 3);
const TC = uid("c0", 4);
const R1 = uid("d0", 1);
const R2 = uid("d0", 2);
const R3 = uid("d0", 3);
const CN1 = uid("e0", 1);
const CN2 = uid("e0", 2);
const CN3 = uid("e0", 3);
const RF1 = uid("f0", 1);
const RF2 = uid("f0", 2);
const RF3 = uid("f0", 3);
const C = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => uid("c1", n));
const S1 = uid("31", 1);
const S2 = uid("31", 2);
const S3 = uid("31", 3);
const S4 = uid("31", 4);
const SI1 = uid("41", 1);
const SI2 = uid("41", 2);
const SEAT = [0, 1, 2, 3, 4].map((n) => uid("51", n));
const PM1 = uid("61", 1);
const PM2 = uid("61", 2);
const PO1 = uid("71", 1);
const PRODUCT = uid("91", 1);
const PRICE = uid("92", 1);
const BENEFIT = [uid("93", 0), uid("93", 1), uid("93", 2)];
const G1 = uid("94", 1);
const G2 = uid("94", 2);
const G3 = uid("94", 3);
const CHECKOUT = uid("95", 1);
const MISSING = uid("99", 1);
const BULK = 130;

const bareOf = (id: string): string => id.replace(/^[a-z]+_/, "");

describe.skipIf(skip !== null)(
	"studio related billing reads (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let ctx: DomainContext;
		let ada = "";

		const read = <K extends RelatedKey>(
			key: K,
			parent: string,
			params: Record<string, string> = {},
		) => {
			const decoded = decodeRelatedQuery(key, new URLSearchParams(params));
			if (!decoded.ok) {
				throw new Error(`${decoded.issue.param}: ${decoded.issue.message}`);
			}
			return readRelated(ctx, key, parent, decoded.query, new Date());
		};
		const ids = (page: { data: Array<{ id: string }> }): string[] =>
			page.data.map((row) => bareOf(row.id));

		beforeAll(async () => {
			kit = await createTestDatabase();
			const q = (sql: string, values: unknown[] = []) =>
				kit.pool.query(sql, values);

			ada = bareOf(
				(
					await kit.internalAdapter.createCustomer({
						email: "ada@example.com",
						first_name: "Ada",
						last_name: "Lovelace",
						phone_number: "+254700000001",
					})
				).id,
			);

			await q(
				`insert into products (id, name, normalized_name, updated_at)
				 values ($1, 'Growth', 'growth', now())`,
				[PRODUCT],
			);
			await q(
				`insert into prices
				 (currency, id, product_id, unit_amount, type, billing_interval, billing_interval_count, updated_at)
				 values ('KES', $1, $2, 2500, 'RECURRING', 'MONTH', 1, now())`,
				[PRICE, PRODUCT],
			);

			for (const [index, method] of [PM1, PM2].entries()) {
				await q(
					`insert into payment_methods
					 (id, customer_id, payment_provider, payer_type, payer_identifier, is_default, created_at, updated_at)
					 values ($1, $2, 'DARAJA', 'phone', $3, $4, $5, $5)`,
					[method, ada, `+25470000000${index + 1}`, index === 0, at(index)],
				);
			}

			for (const [sub, method, status, minutes] of [
				[S1, PM1, "ACTIVE", 1],
				[S2, PM2, "ACTIVE", 2],
				[S3, PM1, "PAST_DUE", 3],
				[S4, null, "ACTIVE", 4],
			] as const) {
				await q(
					`insert into subscriptions
					 (currency, id, customer_id, payment_method_id, status, current_period_start,
					  current_period_end, created_at, updated_at)
					 values ('KES', $1, $2, $3, $4, $5, $6, $5, $5)`,
					[sub, ada, method, status, at(minutes), at(minutes + 60 * 24 * 30)],
				);
			}

			for (const [item, sub] of [
				[SI1, S1],
				[SI2, S2],
			] as const) {
				await q(
					`insert into subscription_items
					 (id, subscription_id, price_id, quantity, created_at, updated_at)
					 values ($1, $2, $3, 3, now(), now())`,
					[item, sub, PRICE],
				);
			}

			for (const [n, item, external, status, assigned, revoked] of [
				[1, SI1, "user_alpha", "ASSIGNED", 1, null],
				[2, SI1, "user_beta", "REVOKED", 2, 3],
				[3, SI1, "user_gamma", "ASSIGNED", 3, null],
				[4, SI2, "user_delta", "ASSIGNED", 4, null],
			] as const) {
				await q(
					`insert into subscription_seats
					 (id, subscription_item_id, external_seat_id, status, assigned_at,
					  revoked_at, created_at, updated_at)
					 values ($1, $2, $3, $4, $5, $6, $5, $5)`,
					[
						SEAT[n],
						item,
						external,
						status,
						at(assigned),
						revoked === null ? null : at(revoked),
					],
				);
			}

			const insertInvoice = (
				id: string,
				number: string,
				columns: {
					subscription: string | null;
					method: string | null;
					status: string;
					total: number;
					created: Date;
				},
			) =>
				q(
					`insert into invoices
					 (id, number, customer_id, subscription_id, payment_method_id, status,
					  subtotal, total, amount_due, currency, due_date, created_at, updated_at)
					 values ($1, $2, $3, $4, $5, $6, $7, $7, $7, 'KES', $8, $9, $9)`,
					[
						id,
						number,
						ada,
						columns.subscription,
						columns.method,
						columns.status,
						columns.total,
						new Date(columns.created.getTime() + 7 * 24 * 60 * MINUTE),
						columns.created,
					],
				);
			await insertInvoice(INV1, "INV-REL-0001", {
				subscription: S1,
				method: PM1,
				status: "OPEN",
				total: 5000,
				created: at(-24 * 60),
			});
			await insertInvoice(INV2, "INV-REL-0002", {
				subscription: S2,
				method: PM2,
				status: "OPEN",
				total: 4000,
				created: at(-23 * 60),
			});
			await insertInvoice(INV3, "INV-REL-0003", {
				subscription: null,
				method: PM1,
				status: "VOID",
				total: 3000,
				created: at(-22 * 60),
			});
			await insertInvoice(INV_NOISE, "INV-REL-0004", {
				subscription: null,
				method: null,
				status: "OPEN",
				total: 2000,
				created: at(-21 * 60),
			});
			await q(
				`insert into invoices
				 (id, number, customer_id, subscription_id, status, subtotal, total,
				  amount_due, currency, due_date, created_at, updated_at)
				 select ('a1000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
				  'INV-BULK-' || lpad(n::text, 3, '0'), $1, $2,
				  case when n % 10 = 0 then 'VOID'::invoice_status else 'OPEN'::invoice_status end,
				  n * 100, n * 100, n * 100, 'KES',
				  $3::timestamptz + make_interval(days => n),
				  $3::timestamptz + make_interval(mins => n),
				  $3::timestamptz + make_interval(mins => n)
				 from generate_series(1, $4::int) as n`,
				[ada, S1, at(0), BULK],
			);

			for (const [id, columns] of [
				[
					IA,
					{
						invoice: INV1,
						sub: S1,
						status: "SUCCEEDED",
						amount: 2500,
						phone: "+254700000001",
						provider: "QKAINVPAY1",
						description: "Invoice payment",
						minute: 1,
					},
				],
				[
					IB,
					{
						invoice: INV1,
						sub: S1,
						status: "FAILED",
						amount: 1000,
						phone: "+254711111111",
						provider: null,
						description: null,
						minute: 2,
					},
				],
				[
					IC,
					{
						invoice: null,
						sub: S2,
						status: "PROCESSING",
						amount: 700,
						phone: "+254722222222",
						provider: null,
						description: "Noise",
						minute: 3,
					},
				],
				[
					ID,
					{
						invoice: null,
						sub: S1,
						status: "REQUIRES_CONFIRMATION",
						amount: 500,
						phone: "+254733333333",
						provider: null,
						description: "Seat top-up",
						minute: 4,
					},
				],
			] as const) {
				await q(
					`insert into payment_intents
					 (id, customer_id, amount, currency, status,
					  subscription_id, invoice_id, description,
					  completed_at, created_at, updated_at)
					 values ($1, $2, $3, 'KES', $4, $5, $6, $7, $8, $9, $9)`,
					[
						id,
						ada,
						columns.amount,
						columns.status,
						columns.sub,
						columns.invoice,
						columns.description,
						columns.status === "SUCCEEDED" ? at(columns.minute) : null,
						at(columns.minute),
					],
				);
				await q(
					`insert into payment_attempts
					 (id, payment_intent_id, provider, network, account, flow, status,
					  provider_reference, payer_type, payer_identifier, amount, currency,
					  asset_id, asset_symbol, asset_decimals, asset_unit, asset_amount,
					  created_at, updated_at)
					 values ($1, $1, 'DARAJA', 'mpesa', '174379', 'PUSH_PROMPT',
					  case when $2 = 'SUCCEEDED' then 'SUCCEEDED'::payment_attempt_status
					       when $2 = 'PROCESSING' then 'PENDING'::payment_attempt_status
					       else 'FAILED'::payment_attempt_status end,
					  $3, 'phone', $4, $5::bigint, 'KES', 'KES', 'KES', 2, 'KES', $5::bigint::numeric, $6, $6)`,
					[
						id,
						columns.status,
						columns.provider,
						columns.phone,
						columns.amount,
						at(columns.minute),
					],
				);
				await q(
					`update payment_intents set latest_attempt_id = $1 where id = $1`,
					[id],
				);
			}

			for (const [id, intent, type, status, amount, reference, minute] of [
				[TA1, IA, "PAYMENT", "COMPLETED", 2500, "QKAINVPAY1", 1],
				[TA2, IA, "PAYMENT", "REVERSED", 500, "RFQKAINV01", 2],
				[TB, IB, "PAYMENT", "FAILED", 1000, "QKAFAILED1", 3],
				[TC, IC, "PAYMENT", "COMPLETED", 700, "NOISE00001", 4],
			] as const) {
				await q(
					`insert into transactions
					 (id, customer_id, payment_intent_id, amount, currency, type, status,
					  provider, provider_reference, description, created_at, updated_at)
					 values ($1, $2, $3, $4, 'KES', $5, $6, 'DARAJA', $7, null, $8, $8)`,
					[id, ada, intent, amount, type, status, reference, at(minute)],
				);
			}

			for (const [id, invoice, transId, first, last, phone, amount, minute] of [
				[R1, INV1, "SLKINVRCPT1", "Ada", "Lovelace", "254700000001", 2500, 1],
				[R2, INV1, "SLKINVRCPT2", "Brian", "Kernighan", "254722222222", 700, 2],
				[R3, null, "SLKNOISE001", "Carol", "Shaw", "254733333333", 900, 3],
			] as const) {
				await q(
					`insert into payment_receipts
					 (id, provider, provider_transaction_id, payment_reference, amount,
					  currency, provider_transaction_time,
					  payer_phone_number, normalized_payer_phone_number, payer_first_name,
					  payer_last_name, matched_invoice_id, raw, created_at, updated_at,
					  status, status_changes, network, asset_id, asset_amount, account, occurred_at)
					 values ($1, 'DARAJA', $2, $3, $4, 'KES', '20260914120000',
					         $6, $6, $7, $8, $9, '{}'::jsonb, $5, $5,
					         'SETTLED', '[]'::jsonb, 'mpesa', 'KES', $4::bigint, '600984', $5)`,
					[
						id,
						transId,
						`REF-${transId}`,
						amount,
						at(minute),
						phone,
						first,
						last,
						invoice,
					],
				);
			}

			for (const [
				id,
				invoice,
				status,
				outcome,
				amount,
				number,
				memo,
				minute,
			] of [
				[
					CN1,
					INV1,
					"ISSUED",
					"REDUCE_AMOUNT_DUE",
					300,
					"CN-REL-0001",
					"Goodwill discount",
					1,
				],
				[
					CN2,
					INV1,
					"VOID",
					"REFUND",
					200,
					"CN-REL-0002",
					"Duplicate charge",
					2,
				],
				[
					CN3,
					INV3,
					"ISSUED",
					"REDUCE_AMOUNT_DUE",
					100,
					"CN-REL-0003",
					"Noise",
					3,
				],
			] as const) {
				await q(
					`insert into credit_notes
					 (currency, id, number, invoice_id, customer_id, status, outcome, amount, memo,
					  voided_at, created_at, updated_at)
					 values ('KES', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)`,
					[
						id,
						number,
						invoice,
						ada,
						status,
						outcome,
						amount,
						memo,
						status === "VOID" ? at(minute) : null,
						at(minute),
					],
				);
			}

			for (const [id, intent, status, amount, minute] of [
				[RF1, IA, "SUCCEEDED", 500, 1],
				[RF2, IA, "PENDING", 300, 2],
				[RF3, IB, "PENDING", 100, 3],
			] as const) {
				await q(
					`insert into refunds
					 (currency, id, payment_intent_id, customer_id, amount, provider, status, succeeded_at,
					  created_at, updated_at)
					 values ('KES', $1, $2, $3, $4, 'DARAJA', $5, $6, $7, $7)`,
					[
						id,
						intent,
						ada,
						amount,
						status,
						status === "SUCCEEDED" ? at(minute) : null,
						at(minute),
					],
				);
			}

			await q(
				`insert into payouts
				 (id, customer_id, amount, currency, status, provider, recipient_identifier,
				  originator_conversation_id, created_at, updated_at)
				 values ($1, $2, 1500, 'KES', 'PENDING', 'DARAJA', '254700000001',
				         'orig-conv-0001', now(), now())`,
				[PO1, ada],
			);

			for (const [n, columns] of [
				[
					1,
					{
						kind: "stk",
						outcome: "processed",
						reference: "ws_CO_REF1",
						receipt: "RCPT1AAA",
						result: "0",
						code: null,
						intent: IA,
						refund: null,
					},
				],
				[
					2,
					{
						kind: "stk",
						outcome: "failed",
						reference: "ws_CO_REF1",
						receipt: null,
						result: "1032",
						code: "cancelled",
						intent: IA,
						refund: null,
					},
				],
				[
					3,
					{
						kind: "stk",
						outcome: "duplicate",
						reference: "ws_CO_REF1",
						receipt: null,
						result: "0",
						code: null,
						intent: IA,
						refund: null,
					},
				],
				[
					4,
					{
						kind: "stk",
						outcome: "processed",
						reference: null,
						receipt: null,
						result: "0",
						code: null,
						intent: IB,
						refund: null,
					},
				],
				[
					5,
					{
						kind: "unknown",
						outcome: "received",
						reference: "ws_CO_REF1",
						receipt: null,
						result: null,
						code: null,
						intent: null,
						refund: null,
					},
				],
				[
					6,
					{
						kind: "reversal",
						outcome: "processed",
						reference: "rev-ref-1",
						receipt: "REVRCPT01",
						result: "0",
						code: null,
						intent: null,
						refund: RF1,
					},
				],
				[
					7,
					{
						kind: "reversal",
						outcome: "failed",
						reference: "rev-ref-1",
						receipt: null,
						result: "2001",
						code: "bad_initiator",
						intent: null,
						refund: RF1,
					},
				],
				[
					8,
					{
						kind: "reversal",
						outcome: "processed",
						reference: "rev-ref-2",
						receipt: null,
						result: "0",
						code: null,
						intent: null,
						refund: RF2,
					},
				],
				[
					9,
					{
						kind: "b2c_result",
						outcome: "processed",
						reference: "orig-conv-0001",
						receipt: "PAYRCPT01",
						result: "0",
						code: null,
						intent: null,
						refund: null,
					},
				],
				[
					10,
					{
						kind: "b2c_result",
						outcome: "interim_result",
						reference: "orig-conv-0001",
						receipt: null,
						result: null,
						code: "timeout",
						intent: null,
						refund: null,
					},
				],
				[
					11,
					{
						kind: "transaction_status",
						outcome: "processed",
						reference: "orig-conv-0001",
						receipt: null,
						result: "0",
						code: null,
						intent: null,
						refund: null,
					},
				],
				[
					12,
					{
						kind: "b2c_result",
						outcome: "processed",
						reference: "orig-conv-9999",
						receipt: null,
						result: "0",
						code: null,
						intent: null,
						refund: null,
					},
				],
			] as const) {
				await q(
					`insert into provider_callbacks
					 (currency, id, provider, route, kind, headers, outcome, outcome_code, provider_code,
					  provider_reference, receipt_number, payment_intent_id, refund_id,
					  created_at, updated_at)
					 values ('KES', $1, 'DARAJA', '/callbacks/daraja', $2, '{}'::jsonb, $3, $4, $5, $6, $7, $8, $9, $10, $10)`,
					[
						C[n],
						columns.kind,
						columns.outcome,
						columns.code,
						columns.result,
						columns.reference,
						columns.receipt,
						columns.intent,
						columns.refund,
						at(n),
					],
				);
			}

			for (const n of [1, 9]) {
				await q(
					`insert into provider_callbacks (id,currency,provider,route,kind,headers,outcome,provider_reference,created_at,updated_at)
 select $1,currency,'OTHER',route,kind,headers,outcome,provider_reference,created_at,updated_at from provider_callbacks where id=$2`,
					[uid("ca", n), C[n]],
				);
			}
			for (const n of [1, 2]) {
				await q(
					`insert into benefits (id, type, name, slug, properties, active, updated_at)
					 values ($1, 'CUSTOM', $2, $3, '{}'::jsonb, true, now())`,
					[BENEFIT[n], `Priority support ${n}`, `priority-support-${n}`],
				);
			}
			for (const [id, benefit, sub, status, granted, revoked] of [
				[G1, BENEFIT[1], S1, "GRANTED", 1, null],
				[G2, BENEFIT[2], S1, "REVOKED", 2, 3],
				[G3, BENEFIT[1], S2, "GRANTED", 3, null],
			] as const) {
				await q(
					`insert into benefit_grants
					 (id, benefit_id, customer_id, subscription_id, status, granted_at,
					  revoked_at, created_at, updated_at)
					 values ($1, $2, $3, $4, $5, $6, $7, $8, $8)`,
					[
						id,
						benefit,
						ada,
						sub,
						status,
						at(granted),
						revoked === null ? null : at(revoked),
						at(granted),
					],
				);
			}

			let eventNumber = 0;
			for (const objectType of [
				["invoice", INV1],
				["subscription", S1],
				["payment_intent", IA],
				["payment_method", PM1],
				["refund", RF1],
				["credit_note", CN1],
				["checkout_session", CHECKOUT],
			] as const) {
				const [type, objectId] = objectType;
				for (const [index, [name, objectKind]] of [
					["paid", type],
					["created", type],
					["voided", type],
					["noise", "customer"],
				].entries()) {
					eventNumber += 1;
					await q(
						`insert into events
						 (id, type, data, object_type, object_id, api_version, idempotency_key,
						  delivery_count, successful_deliveries, failed_deliveries, created_at)
						 values ($1, $2, '{}'::jsonb, $3, $4, '2026-11-26', $5, 0, 0, 0, $6)`,
						[
							uid("81", eventNumber),
							`${type}.${name}`,
							objectKind,
							objectId,
							`related-billing-${eventNumber}`,
							at(index),
						],
					);
				}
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

		describe("invoices.payment-intents", () => {
			const key = "invoices.payment-intents";
			it("lists newest first with the total", async () => {
				const page = await read(key, `in_${INV1}`);
				expect(ids(page)).toEqual([IB, IA]);
				expect(page.total).toBe(2);
				expect(page.hasMore).toBe(false);
				expect(page.data[0]?.id).toBe(`pi_${IB}`);
			});
			it("sorts by amount both ways", async () => {
				expect(
					ids(await read(key, `in_${INV1}`, { sort: "amount", order: "asc" })),
				).toEqual([IB, IA]);
				expect(
					ids(await read(key, `in_${INV1}`, { sort: "amount", order: "desc" })),
				).toEqual([IA, IB]);
			});
			it("filters by status", async () => {
				const page = await read(key, `in_${INV1}`, { status: "SUCCEEDED" });
				expect(ids(page)).toEqual([IA]);
				expect(page.total).toBe(1);
			});
			it("searches text and ids", async () => {
				expect(ids(await read(key, `in_${INV1}`, { q: "QKAINVPAY" }))).toEqual([
					IA,
				]);
				expect(ids(await read(key, `in_${INV1}`, { q: "+254711" }))).toEqual([
					IB,
				]);
				expect(ids(await read(key, `in_${INV1}`, { q: `pi_${IA}` }))).toEqual([
					IA,
				]);
				expect(ids(await read(key, `in_${INV1}`, { q: `pi_${IC}` }))).toEqual(
					[],
				);
			});
		});

		describe("invoices.transactions", () => {
			const key = "invoices.transactions";
			it("lists transactions of every intent of the invoice", async () => {
				const page = await read(key, `in_${INV1}`);
				expect(ids(page)).toEqual([TB, TA2, TA1]);
				expect(page.total).toBe(3);
				expect(page.data[0]?.id).toBe(`txn_${TB}`);
			});
			it("sorts by amount both ways", async () => {
				expect(
					ids(await read(key, `in_${INV1}`, { sort: "amount", order: "asc" })),
				).toEqual([TA2, TB, TA1]);
				expect(
					ids(await read(key, `in_${INV1}`, { sort: "amount", order: "desc" })),
				).toEqual([TA1, TB, TA2]);
			});
			it("filters by type and status", async () => {
				expect(
					ids(
						await read(key, `in_${INV1}`, {
							type: "PAYMENT",
							status: "REVERSED",
						}),
					),
				).toEqual([TA2]);
				expect(
					ids(await read(key, `in_${INV1}`, { status: "FAILED" })),
				).toEqual([TB]);
			});
			it("searches text and ids", async () => {
				expect(ids(await read(key, `in_${INV1}`, { q: "RFQKAINV" }))).toEqual([
					TA2,
				]);
				expect(ids(await read(key, `in_${INV1}`, { q: `txn_${TA1}` }))).toEqual(
					[TA1],
				);
			});
			it("is empty for an invoice without payment intents", async () => {
				expect(await read(key, `in_${INV3}`)).toEqual({
					data: [],
					hasMore: false,
					total: 0,
				});
			});
		});

		describe("invoices.receipts", () => {
			const key = "invoices.receipts";
			it("lists newest first with the total", async () => {
				const page = await read(key, `in_${INV1}`);
				expect(ids(page)).toEqual([R2, R1]);
				expect(page.total).toBe(2);
			});
			it("sorts by amount both ways", async () => {
				expect(
					ids(await read(key, `in_${INV1}`, { sort: "amount", order: "asc" })),
				).toEqual([R2, R1]);
				expect(
					ids(await read(key, `in_${INV1}`, { sort: "amount", order: "desc" })),
				).toEqual([R1, R2]);
			});
			it("searches text and ids", async () => {
				expect(ids(await read(key, `in_${INV1}`, { q: "Kernighan" }))).toEqual([
					R2,
				]);
				expect(
					ids(await read(key, `in_${INV1}`, { q: "SLKINVRCPT1" })),
				).toEqual([R1]);
				expect(ids(await read(key, `in_${INV1}`, { q: "254722" }))).toEqual([
					R2,
				]);
				const first = (await read(key, `in_${INV1}`)).data[0];
				expect(
					ids(await read(key, `in_${INV1}`, { q: first?.id ?? "" })),
				).toEqual([R2]);
			});
		});

		describe("invoices.credit-notes", () => {
			const key = "invoices.credit-notes";
			it("lists newest first with the total", async () => {
				const page = await read(key, `in_${INV1}`);
				expect(ids(page)).toEqual([CN2, CN1]);
				expect(page.total).toBe(2);
				expect(page.data[0]?.id).toBe(`cn_${CN2}`);
			});
			it("sorts by amount both ways", async () => {
				expect(
					ids(await read(key, `in_${INV1}`, { sort: "amount", order: "asc" })),
				).toEqual([CN2, CN1]);
				expect(
					ids(await read(key, `in_${INV1}`, { sort: "amount", order: "desc" })),
				).toEqual([CN1, CN2]);
			});
			it("filters by status and outcome", async () => {
				expect(ids(await read(key, `in_${INV1}`, { status: "VOID" }))).toEqual([
					CN2,
				]);
				expect(
					ids(await read(key, `in_${INV1}`, { outcome: "REDUCE_AMOUNT_DUE" })),
				).toEqual([CN1]);
			});
			it("searches text and ids", async () => {
				expect(ids(await read(key, `in_${INV1}`, { q: "Duplicate" }))).toEqual([
					CN2,
				]);
				expect(
					ids(await read(key, `in_${INV1}`, { q: "CN-REL-0001" })),
				).toEqual([CN1]);
				expect(ids(await read(key, `in_${INV1}`, { q: `cn_${CN1}` }))).toEqual([
					CN1,
				]);
			});
		});

		describe("subscriptions.invoices", () => {
			const key = "subscriptions.invoices";
			const parent = `sub_${S1}`;
			it("lists newest first with the total", async () => {
				const page = await read(key, parent);
				expect(page.total).toBe(BULK + 1);
				expect(page.data).toHaveLength(25);
				expect(page.hasMore).toBe(true);
				expect(page.data[0]?.id).toBe(
					`in_a1000000-0000-4000-8000-${"130".padStart(12, "0")}`,
				);
			});
			it("pages 130+ rows with no gaps or duplicates", async () => {
				const first = await read(key, parent, { limit: "100" });
				const second = await read(key, parent, { limit: "100", offset: "100" });
				expect(first.data).toHaveLength(100);
				expect(first.hasMore).toBe(true);
				expect(second.data).toHaveLength(BULK + 1 - 100);
				expect(second.hasMore).toBe(false);
				expect(second.total).toBe(BULK + 1);
				const all = [...ids(first), ...ids(second)];
				expect(new Set(all).size).toBe(BULK + 1);
				expect(all.at(-1)).toBe(INV1);
				expect(
					(await read(key, parent, { limit: "100", offset: "131" })).data,
				).toEqual([]);
			});
			it("sorts by created and number both ways", async () => {
				const oldest = await read(key, parent, {
					sort: "created",
					order: "asc",
					limit: "3",
				});
				expect(ids(oldest)).toEqual([
					INV1,
					"a1000000-0000-4000-8000-000000000001",
					"a1000000-0000-4000-8000-000000000002",
				]);
				const byNumber = await read(key, parent, {
					sort: "number",
					order: "desc",
					limit: "2",
				});
				expect(byNumber.data.map((row) => row.number)).toEqual([
					"INV-REL-0001",
					"INV-BULK-130",
				]);
				const byTotal = await read(key, parent, {
					sort: "total",
					order: "asc",
					limit: "2",
				});
				expect(byTotal.data.map((row) => row.number)).toEqual([
					"INV-BULK-001",
					"INV-BULK-002",
				]);
			});
			it("filters by status", async () => {
				const voided = await read(key, parent, {
					status: "VOID",
					limit: "100",
				});
				expect(voided.total).toBe(BULK / 10);
				const open = await read(key, parent, { status: "OPEN", limit: "100" });
				expect(open.total).toBe(BULK - BULK / 10 + 1);
			});
			it("searches text and ids", async () => {
				expect(
					(await read(key, parent, { q: "INV-BULK-042" })).data.map(
						(row) => row.number,
					),
				).toEqual(["INV-BULK-042"]);
				expect(ids(await read(key, parent, { q: "INV-REL" }))).toEqual([INV1]);
				expect(ids(await read(key, parent, { q: `in_${INV1}` }))).toEqual([
					INV1,
				]);
				expect(ids(await read(key, parent, { q: `in_${INV2}` }))).toEqual([]);
			});
		});

		describe("subscriptions.payment-intents", () => {
			const key = "subscriptions.payment-intents";
			it("lists newest first with the total", async () => {
				const page = await read(key, `sub_${S1}`);
				expect(ids(page)).toEqual([ID, IB, IA]);
				expect(page.total).toBe(3);
			});
			it("sorts by amount both ways", async () => {
				expect(
					ids(await read(key, `sub_${S1}`, { sort: "amount", order: "asc" })),
				).toEqual([ID, IB, IA]);
				expect(
					ids(await read(key, `sub_${S1}`, { sort: "amount", order: "desc" })),
				).toEqual([IA, IB, ID]);
			});
			it("filters by status", async () => {
				expect(ids(await read(key, `sub_${S1}`, { status: "FAILED" }))).toEqual(
					[IB],
				);
			});
			it("searches text and ids", async () => {
				expect(ids(await read(key, `sub_${S1}`, { q: "Seat top" }))).toEqual([
					ID,
				]);
				expect(ids(await read(key, `sub_${S1}`, { q: `pi_${IA}` }))).toEqual([
					IA,
				]);
			});
		});

		describe("subscriptions.benefit-grants", () => {
			const key = "subscriptions.benefit-grants";
			it("lists newest first with the total", async () => {
				const page = await read(key, `sub_${S1}`);
				expect(ids(page)).toEqual([G2, G1]);
				expect(page.total).toBe(2);
			});
			it("sorts by grantedAt both ways", async () => {
				expect(
					ids(
						await read(key, `sub_${S1}`, { sort: "grantedAt", order: "asc" }),
					),
				).toEqual([G1, G2]);
				expect(
					ids(
						await read(key, `sub_${S1}`, { sort: "grantedAt", order: "desc" }),
					),
				).toEqual([G2, G1]);
			});
			it("filters by status", async () => {
				expect(
					ids(await read(key, `sub_${S1}`, { status: "REVOKED" })),
				).toEqual([G2]);
			});
			it("finds a grant by id only", async () => {
				const first = (await read(key, `sub_${S1}`)).data[0];
				expect(
					ids(await read(key, `sub_${S1}`, { q: first?.id ?? "" })),
				).toEqual([G2]);
				expect((await read(key, `sub_${S1}`, { q: "Priority" })).total).toBe(0);
			});
		});

		describe("subscriptions.seats", () => {
			const key = "subscriptions.seats";
			it("lists newest first with the total", async () => {
				const page = await read(key, `sub_${S1}`);
				expect(ids(page)).toEqual([SEAT[3], SEAT[2], SEAT[1]]);
				expect(page.total).toBe(3);
				expect(page.data[0]).toEqual({
					id: `seat_${SEAT[3]}`,
					externalSeatId: "user_gamma",
					assignedAt: at(3).toISOString(),
					status: "ASSIGNED",
					revokedAt: null,
				});
				expect(page.data[1]?.revokedAt).toBe(at(3).toISOString());
			});
			it("sorts by assigned and status both ways", async () => {
				expect(
					ids(await read(key, `sub_${S1}`, { sort: "assigned", order: "asc" })),
				).toEqual([SEAT[1], SEAT[2], SEAT[3]]);
				expect(
					ids(
						await read(key, `sub_${S1}`, { sort: "assigned", order: "desc" }),
					),
				).toEqual([SEAT[3], SEAT[2], SEAT[1]]);
				expect(
					(
						await read(key, `sub_${S1}`, { sort: "status", order: "asc" })
					).data.map((row) => row.status),
				).toEqual(["ASSIGNED", "ASSIGNED", "REVOKED"]);
				expect(
					(await read(key, `sub_${S1}`, { sort: "status", order: "desc" }))
						.data[0]?.status,
				).toBe("REVOKED");
			});
			it("filters by status", async () => {
				const page = await read(key, `sub_${S1}`, { status: "REVOKED" });
				expect(ids(page)).toEqual([SEAT[2]]);
				expect(page.total).toBe(1);
			});
			it("searches text and ids", async () => {
				expect(ids(await read(key, `sub_${S1}`, { q: "user_beta" }))).toEqual([
					SEAT[2],
				]);
				expect(
					ids(await read(key, `sub_${S1}`, { q: `seat_${SEAT[1]}` })),
				).toEqual([SEAT[1]]);
				expect(ids(await read(key, `sub_${S1}`, { q: "user_delta" }))).toEqual(
					[],
				);
			});
			it("is empty for a subscription without items", async () => {
				expect(await read(key, `sub_${S4}`)).toEqual({
					data: [],
					hasMore: false,
					total: 0,
				});
			});
		});

		describe("payment-intents.callbacks", () => {
			const key = "payment-intents.callbacks";
			it("lists newest first with the total", async () => {
				const page = await read(key, `pi_${IA}`);
				expect(ids(page)).toEqual([C[3], C[2], C[1]]);
				expect(page.total).toBe(3);
				expect(page.data[0]?.object).toEqual({
					type: "payment_intent",
					id: `pi_${IA}`,
				});
			});
			it("sorts by outcome both ways", async () => {
				expect(
					ids(await read(key, `pi_${IA}`, { sort: "outcome", order: "asc" })),
				).toEqual([C[1], C[3], C[2]]);
				expect(
					ids(await read(key, `pi_${IA}`, { sort: "outcome", order: "desc" })),
				).toEqual([C[2], C[3], C[1]]);
				expect(
					ids(await read(key, `pi_${IA}`, { sort: "created", order: "asc" })),
				).toEqual([C[1], C[2], C[3]]);
			});
			it("filters by outcome", async () => {
				expect(ids(await read(key, `pi_${IA}`, { outcome: "failed" }))).toEqual(
					[C[2]],
				);
			});
			it("searches text and ids", async () => {
				expect(ids(await read(key, `pi_${IA}`, { q: "RCPT1AAA" }))).toEqual([
					C[1],
				]);
				expect(ids(await read(key, `pi_${IA}`, { q: "cancelled" }))).toEqual([
					C[2],
				]);
				expect(ids(await read(key, `pi_${IA}`, { q: "1032" }))).toEqual([C[2]]);
				expect(ids(await read(key, `pi_${IA}`, { q: `pcb_${C[3]}` }))).toEqual([
					C[3],
				]);
				expect(ids(await read(key, `pi_${IA}`, { q: `pcb_${C[4]}` }))).toEqual(
					[],
				);
			});
		});

		describe("payment-intents.transactions", () => {
			const key = "payment-intents.transactions";
			it("lists newest first with the total", async () => {
				const page = await read(key, `pi_${IA}`);
				expect(ids(page)).toEqual([TA2, TA1]);
				expect(page.total).toBe(2);
			});
			it("sorts by amount both ways", async () => {
				expect(
					ids(await read(key, `pi_${IA}`, { sort: "amount", order: "asc" })),
				).toEqual([TA2, TA1]);
				expect(
					ids(await read(key, `pi_${IA}`, { sort: "amount", order: "desc" })),
				).toEqual([TA1, TA2]);
			});
			it("filters by type and status", async () => {
				expect(
					ids(
						await read(key, `pi_${IA}`, {
							type: "PAYMENT",
							status: "REVERSED",
						}),
					),
				).toEqual([TA2]);
				expect(ids(await read(key, `pi_${IA}`, { status: "FAILED" }))).toEqual(
					[],
				);
			});
			it("searches text and ids", async () => {
				expect(ids(await read(key, `pi_${IA}`, { q: "QKAINVPAY" }))).toEqual([
					TA1,
				]);
				expect(ids(await read(key, `pi_${IA}`, { q: `txn_${TA2}` }))).toEqual([
					TA2,
				]);
			});
		});

		describe("payment-intents.refunds", () => {
			const key = "payment-intents.refunds";
			it("lists newest first with the total", async () => {
				const page = await read(key, `pi_${IA}`);
				expect(ids(page)).toEqual([RF2, RF1]);
				expect(page.total).toBe(2);
				expect(page.data[1]).toMatchObject({
					id: `ref_${RF1}`,
					paymentIntentId: `pi_${IA}`,
					provider: "DARAJA",
					status: "SUCCEEDED",
					sendStatus: "not_sent",
					mode: "provider",
					reference: null,
					amount: 500,
					currency: "KES",
					reason: "OTHER",
					error: null,
					review: null,
					createdAt: at(1).toISOString(),
				});
			});
			it("sorts by amount both ways", async () => {
				expect(
					ids(await read(key, `pi_${IA}`, { sort: "amount", order: "asc" })),
				).toEqual([RF2, RF1]);
				expect(
					ids(await read(key, `pi_${IA}`, { sort: "amount", order: "desc" })),
				).toEqual([RF1, RF2]);
				expect(
					ids(await read(key, `pi_${IA}`, { sort: "status", order: "desc" })),
				).toEqual([RF1, RF2]);
			});
			it("finds a refund by id", async () => {
				expect(ids(await read(key, `pi_${IA}`, { q: `ref_${RF1}` }))).toEqual([
					RF1,
				]);
				expect(ids(await read(key, `pi_${IA}`, { q: `ref_${RF3}` }))).toEqual(
					[],
				);
			});
		});

		describe("payment-methods.subscriptions", () => {
			const key = "payment-methods.subscriptions";
			it("lists newest first with the total", async () => {
				const page = await read(key, `pm_${PM1}`);
				expect(ids(page)).toEqual([S3, S1]);
				expect(page.total).toBe(2);
			});
			it("sorts by created and periodEnd both ways", async () => {
				expect(
					ids(await read(key, `pm_${PM1}`, { sort: "created", order: "asc" })),
				).toEqual([S1, S3]);
				expect(
					ids(
						await read(key, `pm_${PM1}`, { sort: "periodEnd", order: "desc" }),
					),
				).toEqual([S3, S1]);
			});
			it("filters by status", async () => {
				expect(ids(await read(key, `pm_${PM1}`, { status: "ACTIVE" }))).toEqual(
					[S1],
				);
			});
			it("finds a subscription by id", async () => {
				expect(ids(await read(key, `pm_${PM1}`, { q: `sub_${S3}` }))).toEqual([
					S3,
				]);
				expect(ids(await read(key, `pm_${PM1}`, { q: `sub_${S2}` }))).toEqual(
					[],
				);
			});
		});

		describe("payment-methods.invoices", () => {
			const key = "payment-methods.invoices";
			it("lists newest first with the total", async () => {
				const page = await read(key, `pm_${PM1}`);
				expect(ids(page)).toEqual([INV3, INV1]);
				expect(page.total).toBe(2);
			});
			it("sorts by total both ways", async () => {
				expect(
					ids(await read(key, `pm_${PM1}`, { sort: "total", order: "asc" })),
				).toEqual([INV3, INV1]);
				expect(
					ids(await read(key, `pm_${PM1}`, { sort: "total", order: "desc" })),
				).toEqual([INV1, INV3]);
			});
			it("filters by status", async () => {
				expect(ids(await read(key, `pm_${PM1}`, { status: "VOID" }))).toEqual([
					INV3,
				]);
			});
			it("searches text and ids", async () => {
				expect(ids(await read(key, `pm_${PM1}`, { q: "REL-0001" }))).toEqual([
					INV1,
				]);
				expect(ids(await read(key, `pm_${PM1}`, { q: `in_${INV3}` }))).toEqual([
					INV3,
				]);
			});
		});

		describe("payouts.callbacks", () => {
			const key = "payouts.callbacks";
			it("lists the payout's callbacks newest first", async () => {
				const page = await read(key, `po_${PO1}`);
				expect(ids(page)).toEqual([C[11], C[10], C[9]]);
				expect(page.total).toBe(3);
				expect(page.data[2]?.object).toEqual({
					type: "payout",
					id: `po_${PO1}`,
				});
			});
			it("sorts by outcome and created both ways", async () => {
				expect(
					ids(await read(key, `po_${PO1}`, { sort: "outcome", order: "asc" })),
				).toEqual([C[9], C[11], C[10]]);
				expect(
					ids(await read(key, `po_${PO1}`, { sort: "outcome", order: "desc" })),
				).toEqual([C[10], C[11], C[9]]);
				expect(
					ids(await read(key, `po_${PO1}`, { sort: "created", order: "asc" })),
				).toEqual([C[9], C[10], C[11]]);
			});
			it("filters by outcome", async () => {
				expect(
					ids(await read(key, `po_${PO1}`, { outcome: "interim_result" })),
				).toEqual([C[10]]);
			});
			it("searches text and ids", async () => {
				expect(ids(await read(key, `po_${PO1}`, { q: "PAYRCPT01" }))).toEqual([
					C[9],
				]);
				expect(ids(await read(key, `po_${PO1}`, { q: "timeout" }))).toEqual([
					C[10],
				]);
				expect(ids(await read(key, `po_${PO1}`, { q: `pcb_${C[9]}` }))).toEqual(
					[C[9]],
				);
				expect(
					ids(await read(key, `po_${PO1}`, { q: `pcb_${C[12]}` })),
				).toEqual([]);
			});
			it("is empty for a payout that does not exist", async () => {
				expect(await read(key, `po_${MISSING}`)).toEqual({
					data: [],
					hasMore: false,
					total: 0,
				});
			});
		});

		describe("refunds.callbacks", () => {
			const key = "refunds.callbacks";
			it("lists newest first with the total", async () => {
				const page = await read(key, `ref_${RF1}`);
				expect(ids(page)).toEqual([C[7], C[6]]);
				expect(page.total).toBe(2);
				expect(page.data[0]?.object).toEqual({
					type: "refund",
					id: `ref_${RF1}`,
				});
			});
			it("sorts by outcome both ways", async () => {
				expect(
					ids(await read(key, `ref_${RF1}`, { sort: "outcome", order: "asc" })),
				).toEqual([C[6], C[7]]);
				expect(
					ids(
						await read(key, `ref_${RF1}`, { sort: "outcome", order: "desc" }),
					),
				).toEqual([C[7], C[6]]);
			});
			it("filters by outcome", async () => {
				expect(
					ids(await read(key, `ref_${RF1}`, { outcome: "failed" })),
				).toEqual([C[7]]);
			});
			it("searches text and ids", async () => {
				expect(ids(await read(key, `ref_${RF1}`, { q: "REVRCPT01" }))).toEqual([
					C[6],
				]);
				expect(ids(await read(key, `ref_${RF1}`, { q: "2001" }))).toEqual([
					C[7],
				]);
				expect(
					ids(await read(key, `ref_${RF1}`, { q: `pcb_${C[6]}` })),
				).toEqual([C[6]]);
				expect(
					ids(await read(key, `ref_${RF1}`, { q: `pcb_${C[8]}` })),
				).toEqual([]);
			});
		});

		describe("callbacks.same-reference", () => {
			const key = "callbacks.same-reference";
			it("lists the other callbacks with the same reference", async () => {
				const page = await read(key, `pcb_${C[1]}`);
				expect(ids(page)).toEqual([C[5], C[3], C[2]]);
				expect(page.total).toBe(3);
				expect(ids(await read(key, `pcb_${C[6]}`))).toEqual([C[7]]);
			});
			it("sorts by outcome and created both ways", async () => {
				expect(
					ids(
						await read(key, `pcb_${C[1]}`, { sort: "outcome", order: "asc" }),
					),
				).toEqual([C[5], C[3], C[2]]);
				expect(
					ids(
						await read(key, `pcb_${C[1]}`, { sort: "outcome", order: "desc" }),
					),
				).toEqual([C[2], C[3], C[5]]);
				expect(
					ids(
						await read(key, `pcb_${C[1]}`, { sort: "created", order: "asc" }),
					),
				).toEqual([C[2], C[3], C[5]]);
			});
			it("filters by outcome", async () => {
				expect(
					ids(await read(key, `pcb_${C[1]}`, { outcome: "failed" })),
				).toEqual([C[2]]);
			});
			it("searches text and ids", async () => {
				expect(ids(await read(key, `pcb_${C[1]}`, { q: "1032" }))).toEqual([
					C[2],
				]);
				expect(
					ids(await read(key, `pcb_${C[1]}`, { q: `pcb_${C[3]}` })),
				).toEqual([C[3]]);
				expect(
					ids(await read(key, `pcb_${C[1]}`, { q: `pcb_${C[1]}` })),
				).toEqual([]);
			});
			it("is empty when the callback has no reference", async () => {
				expect(await read(key, `pcb_${C[4]}`)).toEqual({
					data: [],
					hasMore: false,
					total: 0,
				});
				expect(await read(key, `pcb_${MISSING}`)).toEqual({
					data: [],
					hasMore: false,
					total: 0,
				});
			});
		});

		describe.each([
			["invoices.events", `in_${INV1}`, "invoice"],
			["subscriptions.events", `sub_${S1}`, "subscription"],
			["payment-intents.events", `pi_${IA}`, "payment_intent"],
			["payment-methods.events", `pm_${PM1}`, "payment_method"],
			["refunds.events", `ref_${RF1}`, "refund"],
			["credit-notes.events", `cn_${CN1}`, "credit_note"],
			["checkout-sessions.events", `cs_${CHECKOUT}`, "checkout_session"],
		] as const)("%s", (key, parent, objectType) => {
			it("lists newest first and leaves out other object types", async () => {
				const page = await read(key, parent);
				expect(page.data.map((row) => row.type)).toEqual([
					`${objectType}.voided`,
					`${objectType}.created`,
					`${objectType}.paid`,
				]);
				expect(page.total).toBe(3);
				expect(page.hasMore).toBe(false);
			});
			it("sorts by type both ways", async () => {
				expect(
					(await read(key, parent, { sort: "type", order: "asc" })).data.map(
						(row) => row.type,
					),
				).toEqual([
					`${objectType}.created`,
					`${objectType}.paid`,
					`${objectType}.voided`,
				]);
				expect(
					(await read(key, parent, { sort: "type", order: "desc" })).data.map(
						(row) => row.type,
					),
				).toEqual([
					`${objectType}.voided`,
					`${objectType}.paid`,
					`${objectType}.created`,
				]);
			});
			it("searches by type and id", async () => {
				expect(
					(await read(key, parent, { q: "paid" })).data.map((row) => row.type),
				).toEqual([`${objectType}.paid`]);
				const [first] = (await read(key, parent)).data;
				expect(
					(await read(key, parent, { q: first?.id ?? "" })).data.map(
						(row) => row.id,
					),
				).toEqual([first?.id]);
			});
		});
	},
);
