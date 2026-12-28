import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import type { DomainContext } from "../src/lanes/domain";
import { receiptListQuerySchema } from "../src/lanes/domain/contract";
import type {
	ReceiptListQueryInput,
	ReceiptSummary,
} from "../src/lanes/domain/contract";
import { DOMAIN_ERROR_STATUS } from "../src/lanes/domain/errors";
import {
	readPaymentIntentDetail,
	readReceiptDetail,
	readReceipts,
	readTransactionDetail,
} from "../src/lanes/domain/read";
import { MPESA_REGISTRY } from "./support/payment-registry";
import { rejection } from "./support/rejection";

const skip = integrationUnavailableReason();

const uuid = (tail: string): string =>
	`00000000-0000-4000-8000-${tail.padStart(12, "0")}`;

const BASE = Date.parse("2026-09-14T12:00:00Z");
const MINUTE = 60_000;
const SECOND = 1_000;
const at = (offsetMs: number): Date => new Date(BASE + offsetMs);

const INVOICE = [uuid("1000"), uuid("1001")];
const INVOICE_NUMBER = ["INV-RCPT-0001", "INV-RCPT-0002"];
const INTENT_PAID = uuid("2000");
const INTENT_CLAIM = uuid("2001");
const INTENT_STK = uuid("2002");
const TXN = uuid("3000");
const TXN_STK = uuid("3001");

type SeedReceipt = {
	id: string;
	transId: string;
	billRef: string;
	amount: number;
	phone: string;
	normalizedPhone: string | null;
	masked: boolean;
	names: [string | null, string | null, string | null];
	invoice: string | null;
	intent: string | null;
	transaction: string | null;
	receiverReference: string | null;
};

const RECEIPTS: SeedReceipt[] = [
	{
		id: uuid("7000"),
		transId: "SLK4AAAA01",
		billRef: "INV-RCPT-0001",
		amount: 250_000,
		phone: "254700000001",
		normalizedPhone: "+254700000001",
		masked: false,
		names: ["Ada", "Grace", "Lovelace"],
		invoice: INVOICE[0] ?? null,
		intent: INTENT_PAID,
		transaction: TXN,
		receiverReference: "",
	},
	{
		id: uuid("7001"),
		transId: "SLK4AAAA02",
		billRef: "WRONGREF",
		amount: 45_000,
		phone: "254712***678",
		normalizedPhone: null,
		masked: true,
		names: ["Juma", null, "Otieno"],
		invoice: null,
		intent: null,
		transaction: null,
		receiverReference: null,
	},
	{
		id: uuid("7002"),
		transId: "SLK4AAAA03",
		billRef: "ACME",
		amount: 120_000,
		phone: "254700000002",
		normalizedPhone: "+254700000002",
		masked: false,
		names: ["Brian", "", "Kernighan"],
		invoice: null,
		intent: INTENT_CLAIM,
		transaction: null,
		receiverReference: "ACME",
	},
	{
		id: uuid("7003"),
		transId: "QWE5BBBB04",
		billRef: "INV-RCPT-0002",
		amount: 90_000,
		phone: "254700000003",
		normalizedPhone: "+254700000003",
		masked: false,
		names: ["Carol", null, "Shaw"],
		invoice: INVOICE[1] ?? null,
		intent: null,
		transaction: null,
		receiverReference: null,
	},
	{
		id: uuid("7004"),
		transId: "QWE5BBBB05",
		billRef: "acme-2",
		amount: 30_000,
		phone: "254733000005",
		normalizedPhone: "+254733000005",
		masked: false,
		names: [null, null, null],
		invoice: null,
		intent: null,
		transaction: null,
		receiverReference: null,
	},
	{
		id: uuid("7005"),
		transId: "QWE5BBBB06",
		billRef: "INV-RCPT-0001",
		amount: 10_000,
		phone: "254700000001",
		normalizedPhone: "+254700000001",
		masked: false,
		names: ["Ada", null, "Lovelace"],
		invoice: INVOICE[0] ?? null,
		intent: null,
		transaction: null,
		receiverReference: null,
	},
];

const receiptAt = (index: number): Date => at(index * MINUTE);
const recordedAt = (index: number): Date => at(index * MINUTE - 2 * SECOND);
const payloadOf = (receipt: SeedReceipt) => ({
	callback: { trans_id: receipt.transId, bill_ref_number: receipt.billRef },
	payload: { TransID: receipt.transId, BillRefNumber: receipt.billRef },
});

const newestFirst = (ids: string[]): string[] => [...ids].reverse();
const ALL_IDS = RECEIPTS.map((receipt) => receipt.id);

describe.skipIf(skip !== null)(
	"studio domain receipt reads (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let ctx: DomainContext;
		let adaId: string;
		let brianId: string;

		const list = (query: ReceiptListQueryInput) =>
			readReceipts(ctx, receiptListQuerySchema.parse(query));
		const ids = (rows: ReceiptSummary[]): string[] => rows.map((row) => row.id);

		beforeAll(async () => {
			kit = await createTestDatabase();

			const created: string[] = [];
			for (const customer of [
				{
					email: "ada@example.com",
					first_name: "Ada",
					last_name: "Lovelace",
					phone_number: "+254700000001",
				},
				{
					email: "brian@example.com",
					first_name: "Brian",
					last_name: "Kernighan",
					phone_number: "+254700000002",
				},
				{
					email: "carol@example.com",
					first_name: "Carol",
					last_name: "Shaw",
					phone_number: "+254700000003",
				},
			]) {
				const response = await kit.internalAdapter.createCustomer(customer);
				created.push(response.id);
			}
			adaId = created[0] ?? "";
			brianId = created[1] ?? "";
			const bare = (id: string): string => id.slice("cus_".length);
			const carolId = created[2] ?? "";

			for (const [index, id] of INVOICE.entries()) {
				await kit.pool.query(
					`insert into invoices
					 (id, number, customer_id, status, subtotal, total, amount_due, currency, due_date, updated_at)
					 values ($1, $2, $3, 'OPEN', 5000, 5000, 5000, 'KES', now() + interval '7 days', now())`,
					[id, INVOICE_NUMBER[index], bare(index === 0 ? adaId : carolId)],
				);
			}

			for (const intent of [
				{ id: INTENT_PAID, customer: adaId, status: "SUCCEEDED" },
				{ id: INTENT_CLAIM, customer: brianId, status: "PROCESSING" },
				{ id: INTENT_STK, customer: carolId, status: "SUCCEEDED" },
			]) {
				await kit.pool.query(
					`insert into payment_intents
					 (id, customer_id, amount, currency,
					  status, description, completed_at, created_at, updated_at)
					 values ($1, $2, 2500, 'KES', $3, null, $4, $5, $5)`,
					[
						intent.id,
						bare(intent.customer),
						intent.status,
						intent.status === "SUCCEEDED" ? at(0) : null,
						at(-MINUTE),
					],
				);
			}

			for (const transaction of [
				{
					id: TXN,
					customer: adaId,
					intent: INTENT_PAID,
					reference: "SLK4AAAA01",
				},
				{
					id: TXN_STK,
					customer: carolId,
					intent: INTENT_STK,
					reference: "STK9CCCC01",
				},
			]) {
				await kit.pool.query(
					`insert into transactions
					 (id, customer_id, payment_intent_id, amount, currency, type, status,
					  provider, provider_reference, description, created_at, updated_at)
					 values ($1, $2, $3, 250000, 'KES', 'PAYMENT', 'COMPLETED', 'DARAJA', $4, null, $5, $5)`,
					[
						transaction.id,
						bare(transaction.customer),
						transaction.intent,
						transaction.reference,
						at(0),
					],
				);
			}

			for (const [index, receipt] of RECEIPTS.entries()) {
				await kit.pool.query(
					`insert into payment_receipts
					 (id, provider, provider_transaction_id, payment_reference, amount, currency,
					  provider_transaction_time,
					  receiver_reference, account_balance_snapshot, external_reference,
					  payer_phone_number, normalized_payer_phone_number, payer_is_masked,
					  payer_first_name, payer_middle_name, payer_last_name,
					  matched_invoice_id, payment_intent_id, transaction_record_id,
					  raw, created_at, updated_at, status, status_changes, network,
					  asset_id, asset_amount, account, occurred_at)
					 values ($1, 'DARAJA', $2, $3, $4, 'KES', $5, $7, $8, $9,
					         $10, $11, $12, $13, $14, $15, $16, $17, $18, $19::jsonb, $20, $21,
					         'SETTLED', '[]'::jsonb, 'mpesa', 'KES', $4::bigint, '600984', $6)`,
					[
						receipt.id,
						receipt.transId,
						receipt.billRef,
						receipt.amount,
						`2026091415${String(index).padStart(2, "0")}00`,
						recordedAt(index),
						receipt.receiverReference,
						index === 0 ? "1482350.00" : "",
						index === 0 ? "ACME-ERP-40210" : null,
						receipt.phone,
						receipt.normalizedPhone,
						receipt.masked,
						receipt.names[0],
						receipt.names[1],
						receipt.names[2],
						receipt.invoice,
						receipt.intent,
						receipt.transaction,
						JSON.stringify(payloadOf(receipt)),
						receiptAt(index),
						new Date(receiptAt(index).getTime() + 400),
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

		it("pages newest first with no gaps or duplicates, and back again", async () => {
			const pages: ReceiptSummary[][] = [];
			let cursor: string | undefined;
			for (;;) {
				const page = await list({ limit: 2, startingAfter: cursor });
				pages.push(page.data);
				if (!page.hasMore) break;
				cursor = page.data[page.data.length - 1]?.id;
				if (pages.length > RECEIPTS.length)
					throw new Error("paging never ended");
			}
			expect(pages.map((page) => page.length)).toEqual([2, 2, 2]);
			expect(pages.flatMap(ids)).toEqual(newestFirst(ALL_IDS));

			const oldest = pages[2]?.[0]?.id;
			const back = await list({ limit: 2, endingBefore: oldest });
			expect(ids(back.data)).toEqual(ids(pages[1] ?? []));
			expect(back.hasMore).toBe(true);

			const top = await list({ limit: 2, endingBefore: pages[1]?.[0]?.id });
			expect(ids(top.data)).toEqual(ids(pages[0] ?? []));
			expect(top.hasMore).toBe(false);
		});

		it("filters by each match", async () => {
			const matched = await list({ match: "matched" });
			expect(ids(matched.data)).toEqual([
				uuid("7005"),
				uuid("7003"),
				uuid("7000"),
			]);
			expect(matched.data.every((row) => row.match === "matched")).toBe(true);

			const claimed = await list({ match: "claimed" });
			expect(ids(claimed.data)).toEqual([uuid("7002")]);
			expect(claimed.data[0]?.match).toBe("claimed");

			const unmatched = await list({ match: "unmatched" });
			expect(ids(unmatched.data)).toEqual([uuid("7004"), uuid("7001")]);
			expect(unmatched.data.every((row) => row.match === "unmatched")).toBe(
				true,
			);

			const pagedMatch = await list({ match: "matched", limit: 2 });
			expect(ids(pagedMatch.data)).toEqual([uuid("7005"), uuid("7003")]);
			expect(pagedMatch.hasMore).toBe(true);
			const rest = await list({
				match: "matched",
				limit: 2,
				startingAfter: uuid("7003"),
			});
			expect(ids(rest.data)).toEqual([uuid("7000")]);
			expect(rest.hasMore).toBe(false);
		});

		it("searches by receipt number in any case", async () => {
			const page = await list({ search: "slk4aaaa03" });
			expect(ids(page.data)).toEqual([uuid("7002")]);

			const prefix = await list({ search: "SLK4" });
			expect(ids(prefix.data)).toEqual([
				uuid("7002"),
				uuid("7001"),
				uuid("7000"),
			]);
		});

		it("searches by account number", async () => {
			const page = await list({ search: "inv-rcpt-0002" });
			expect(ids(page.data)).toEqual([uuid("7003")]);

			const acme = await list({ search: "ACME" });
			expect(ids(acme.data)).toEqual([uuid("7004"), uuid("7002")]);
		});

		it("searches by payer phone, with or without the plus, masked or not", async () => {
			const plus = await list({ search: "+254700000002" });
			expect(ids(plus.data)).toEqual([uuid("7002")]);

			const digits = await list({ search: "254700000001" });
			expect(ids(digits.data)).toEqual([uuid("7005"), uuid("7000")]);

			const masked = await list({ search: "254712" });
			expect(ids(masked.data)).toEqual([uuid("7001")]);
		});

		it("searches by payer name across its parts, and combines with match", async () => {
			const fullName = await list({ search: "grace lovelace" });
			expect(ids(fullName.data)).toEqual([uuid("7000")]);

			const both = await list({ search: "SLK4", match: "unmatched" });
			expect(ids(both.data)).toEqual([uuid("7001")]);

			const none = await list({ search: "nobody-paid-this" });
			expect(none).toEqual({ data: [], hasMore: false });
		});

		it("pages a search newest first", async () => {
			const first = await list({ search: "2547", limit: 4 });
			expect(ids(first.data)).toEqual(newestFirst(ALL_IDS).slice(0, 4));
			expect(first.hasMore).toBe(true);

			const second = await list({
				search: "2547",
				limit: 4,
				startingAfter: first.data[3]?.id,
			});
			expect(ids(second.data)).toEqual(newestFirst(ALL_IDS).slice(4));
			expect(second.hasMore).toBe(false);
		});

		it("maps a list row with prefixed links, its invoice number and its payer", async () => {
			const page = await list({});
			const first = page.data.find((row) => row.id === uuid("7000"));
			expect(first).toMatchObject({
				id: uuid("7000"),
				status: "SETTLED",
				match: "matched",
				provider: "DARAJA",
				network: "mpesa",
				receiptNumber: "SLK4AAAA01",
				accountReference: "INV-RCPT-0001",
				amount: 250_000,
				currency: "KES",
				assetId: "KES",
				reviewReason: null,
				payerName: "Ada Grace Lovelace",
				payerPhone: "254700000001",
				payerPhoneMasked: false,
				paybill: "600984",
				invoiceId: `in_${INVOICE[0]}`,
				invoiceNumber: "INV-RCPT-0001",
				paymentIntentId: `pi_${INTENT_PAID}`,
				transactionId: `txn_${TXN}`,
				customerId: expect.stringMatching(/^cus_/),
				customerName: "Ada Lovelace",
				matchReason: null,
				unappliedAmount: 0,
				callbackId: null,
				receivedAt: recordedAt(0).toISOString(),
				createdAt: receiptAt(0).toISOString(),
			});

			const second = page.data.find((row) => row.id === uuid("7003"));
			expect(second?.invoiceNumber).toBe("INV-RCPT-0002");

			const nameless = page.data.find((row) => row.id === uuid("7004"));
			expect(nameless?.payerName).toBeNull();
			expect(nameless?.invoiceId).toBeNull();
			expect(nameless?.invoiceNumber).toBeNull();
			expect(nameless?.paymentIntentId).toBeNull();
			expect(nameless?.transactionId).toBeNull();
			expect(nameless?.customerId).toBeNull();
			expect(nameless?.matchReason).toBe("unknown_account");
			expect(nameless?.unappliedAmount).toBe(nameless?.amount);

			const masked = page.data.find((row) => row.id === uuid("7001"));
			expect(masked?.payerPhone).toBe("254712***678");
			expect(masked?.payerPhoneMasked).toBe(true);
			expect(masked?.payerName).toBe("Juma Otieno");
		});

		it("reads a matched receipt's detail with its invoice's customer", async () => {
			const detail = await readReceiptDetail(ctx, uuid("7000"));
			expect(detail.receipt).toMatchObject({
				id: uuid("7000"),
				match: "matched",
				invoiceId: `in_${INVOICE[0]}`,
				invoiceNumber: "INV-RCPT-0001",
				paymentIntentId: `pi_${INTENT_PAID}`,
				transactionId: `txn_${TXN}`,
				payerName: "Ada Grace Lovelace",
				receiverReference: null,
				externalReference: "ACME-ERP-40210",
				balanceAfter: "1482350.00",
				providerTime: "20260914150000",
				customerId: adaId,
				customerName: "Ada Lovelace",
				updatedAt: receiptAt(0).toISOString(),
			});
			// SAFETY: RECEIPTS[0] is the first seeded receipt, defined in the RECEIPTS literal above.
			expect(detail.raw).toEqual(payloadOf(RECEIPTS[0] as SeedReceipt));

			const other = await readReceiptDetail(ctx, uuid("7003"));
			expect(other.receipt.customerName).toBe("Carol Shaw");
			expect(other.receipt.balanceAfter).toBeNull();
		});

		it("reads the receipt asset's symbol and decimals from the provider registry", async () => {
			const withAssets: DomainContext = {
				...ctx,
				paymentRegistry: {
					...MPESA_REGISTRY,
					has: (id) => id === "DARAJA",
					adapter: () => ({
						describe: () => ({
							refunds: "provider",
							networks: [
								{
									id: "mpesa",
									assets: [
										{ id: "KES", symbol: "KES", decimals: 2, step: 100n },
									],
								},
							],
						}),
					}),
				},
			};
			const detail = await readReceiptDetail(withAssets, uuid("7000"));
			expect(detail.receipt).toMatchObject({
				assetId: "KES",
				assetAmount: "250000",
				assetSymbol: "KES",
				assetDecimals: 2,
			});
			const listed = await readReceipts(
				withAssets,
				receiptListQuerySchema.parse({}),
			);
			expect(listed.data.find((row) => row.id === uuid("7000"))).toMatchObject({
				assetSymbol: "KES",
				assetDecimals: 2,
			});

			const unknown = await readReceiptDetail(ctx, uuid("7000"));
			expect(unknown.receipt.assetSymbol).toBeNull();
			expect(unknown.receipt.assetDecimals).toBeNull();
		});

		it("names a claimed receipt's customer through its payment intent", async () => {
			const detail = await readReceiptDetail(ctx, uuid("7002"));
			expect(detail.receipt.match).toBe("claimed");
			expect(detail.receipt.invoiceId).toBeNull();
			expect(detail.receipt.paymentIntentId).toBe(`pi_${INTENT_CLAIM}`);
			expect(detail.receipt.customerId).toBe(brianId);
			expect(detail.receipt.customerName).toBe("Brian Kernighan");
			expect(detail.receipt.receiverReference).toBe("ACME");
		});

		it("leaves an unmatched receipt without a customer", async () => {
			const detail = await readReceiptDetail(ctx, uuid("7001").toUpperCase());
			expect(detail.receipt.id).toBe(uuid("7001"));
			expect(detail.receipt.match).toBe("unmatched");
			expect(detail.receipt.customerId).toBeNull();
			expect(detail.receipt.customerName).toBeNull();
			expect(detail.receipt.payerPhoneMasked).toBe(true);
		});

		it("answers unknown_receipt for a missing or malformed id", async () => {
			for (const id of [
				uuid("7fff"),
				"SLK4AAAA01",
				`pi_${INTENT_PAID}`,
				"not-a-uuid",
			]) {
				const error = await rejection(() => readReceiptDetail(ctx, id));
				expect(error.code).toBe("unknown_receipt");
				expect(DOMAIN_ERROR_STATUS[error.code]).toBe(404);
			}
		});

		it("links a payment intent's detail to the receipt that matched or claimed it", async () => {
			const paid = await readPaymentIntentDetail(ctx, `pi_${INTENT_PAID}`);
			expect(paid.paybillReceiptId).toBe(uuid("7000"));
			expect(paid.intent.providerTransactionId).toBe("SLK4AAAA01");

			const claimed = await readPaymentIntentDetail(ctx, `pi_${INTENT_CLAIM}`);
			expect(claimed.paybillReceiptId).toBe(uuid("7002"));

			const stk = await readPaymentIntentDetail(ctx, `pi_${INTENT_STK}`);
			expect(stk.paybillReceiptId).toBeNull();
		});

		it("links a transaction's detail to the receipt that recorded it", async () => {
			const paybill = await readTransactionDetail(ctx, `txn_${TXN}`);
			expect(paybill.paybillReceiptId).toBe(uuid("7000"));

			const stk = await readTransactionDetail(ctx, `txn_${TXN_STK}`);
			expect(stk.paybillReceiptId).toBeNull();
			expect(stk.transaction).toMatchObject({
				channel: null,
				receiptNumber: null,
			});
			expect(paybill.transaction).toMatchObject({
				channel: null,
				receiptNumber: "SLK4AAAA01",
			});
		});

		it("uses the attempt allocated to a receipt even after another flow was tried", async () => {
			await kit.pool.query(
				`insert into payment_attempts
				 (id, payment_intent_id, provider, network, account, flow, status, amount, currency,
				  asset_id, asset_symbol, asset_decimals, asset_unit, asset_amount, created_at, updated_at)
				 values ($1, $3, 'DARAJA', 'mpesa', '600984', 'PUSH_PROMPT', 'SUCCEEDED',
				  250000, 'KES', 'KES', 'KES', 2, 'KES', 250000, $4, $4),
				 ($2, $3, 'DARAJA', 'mpesa', '600984', 'UNSOLICITED', 'SUCCEEDED_LATE',
				  250000, 'KES', 'KES', 'KES', 2, 'KES', 250000, $5, $5)`,
				[uuid("8000"), uuid("8001"), INTENT_PAID, at(0), at(MINUTE)],
			);
			await kit.pool.query(
				`update payment_intents set latest_attempt_id = $1 where id = $2`,
				[uuid("8001"), INTENT_PAID],
			);
			await kit.pool.query(
				`insert into payment_receipt_allocations (id, receipt_id, payment_intent_id, attempt_id, amount, currency, created_at)
				 values ($1, $2, $3, $4, 250000, 'KES', $5)`,
				[uuid("9000"), uuid("7000"), INTENT_PAID, uuid("8000"), at(0)],
			);
			const { transaction } = await readTransactionDetail(ctx, `txn_${TXN}`);
			expect(transaction.channel).toBe("push_prompt");
			await kit.pool.query(
				`update payment_receipts set transaction_record_id = null where id = $1`,
				[uuid("7000")],
			);
			await kit.pool.query(
				`update payment_attempts set receipt_id = $1, provider_reference = 'SLK4AAAA01' where id = $2`,
				[uuid("7000"), uuid("8000")],
			);
			const fromAttempt = await readTransactionDetail(ctx, `txn_${TXN}`);
			expect(fromAttempt.paybillReceiptId).toBe(uuid("7000"));
			expect(fromAttempt.transaction.receiptNumber).toBe("SLK4AAAA01");
		});
	},
);
