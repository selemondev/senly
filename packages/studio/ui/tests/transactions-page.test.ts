import { describe, expect, it } from "vitest";

import type { LedgerEntry } from "../../src/lanes/domain/contract";
import { signedAmount } from "../src/routes/transactions/list";
import {
	groupLedgerEntries,
	initialTransactionsSearch,
	transactionQueryFromSearch,
	transactionsSearchSchema,
} from "../src/routes/transactions/search";

const CURSOR = "txn_40050000-0000-4000-8000-000000895440";
const CUSTOMER = "cus_40010000-000d-4000-8000-0000000f424d";

describe("transactionQueryFromSearch", () => {
	it("forwards the page size and the cursor of the page on screen", () => {
		expect(
			transactionQueryFromSearch({
				limit: 50,
				page: 2,
				starting_after: CURSOR,
			}),
		).toMatchObject({ limit: 50, startingAfter: CURSOR });
	});

	it("forwards the status, type and customer filters when set", () => {
		expect(
			transactionQueryFromSearch({
				...initialTransactionsSearch,
				status: "COMPLETED",
				type: "REFUND",
				customer: CUSTOMER,
			}),
		).toMatchObject({
			status: "COMPLETED",
			type: "REFUND",
			customer: CUSTOMER,
		});
	});

	it("omits the filters when they are absent", () => {
		const query = transactionQueryFromSearch(initialTransactionsSearch);
		expect(query.status).toBeUndefined();
		expect(query.type).toBeUndefined();
		expect(query.customer).toBeUndefined();
	});
});

describe("transactionsSearchSchema", () => {
	it("keeps the cursor, page and filters a shared link carries", () => {
		expect(
			transactionsSearchSchema.parse({
				limit: "50",
				status: "COMPLETED",
				type: "PAYMENT",
				customer: CUSTOMER,
				ending_before: CURSOR,
				page: "3",
			}),
		).toEqual({
			limit: 50,
			status: "COMPLETED",
			type: "PAYMENT",
			customer: CUSTOMER,
			ending_before: CURSOR,
			page: 3,
		});
	});

	it("heals a hand-edited url instead of throwing the reader at an error", () => {
		expect(
			transactionsSearchSchema.parse({
				limit: "abc",
				status: "WEIRD",
				type: "BOGUS",
				page: "x",
			}),
		).toEqual({ limit: 50 });
	});
});

const leg = (
	entryGroupId: string,
	direction: "DEBIT" | "CREDIT",
	amount: number,
): LedgerEntry => ({
	id: `led_${entryGroupId}_${direction}`,
	entryGroupId,
	account: "cash",
	direction,
	amount,
	currency: "KES",
	sourceType: "transaction",
	sourceId: "txn_1",
	transactionId: "txn_1",
	description: null,
	createdAt: "2026-01-01T00:00:00.000Z",
});

describe("groupLedgerEntries", () => {
	it("groups legs by entry group in first-seen order", () => {
		const groups = groupLedgerEntries([
			leg("grp_a", "DEBIT", 100),
			leg("grp_b", "DEBIT", 50),
			leg("grp_a", "CREDIT", 100),
		]);
		expect(groups.map((g) => g.entryGroupId)).toEqual(["grp_a", "grp_b"]);
		expect(groups[0].legs).toHaveLength(2);
		expect(groups[1].legs).toHaveLength(1);
	});

	it("balances a group when its debits and credits cancel", () => {
		const [group] = groupLedgerEntries([
			leg("grp_a", "DEBIT", 100),
			leg("grp_a", "CREDIT", 100),
		]);
		expect(group.balanced).toBe(true);
	});

	it("marks a group unbalanced when the legs do not cancel", () => {
		const [group] = groupLedgerEntries([
			leg("grp_a", "DEBIT", 100),
			leg("grp_a", "CREDIT", 40),
		]);
		expect(group.balanced).toBe(false);
	});
});

describe("signedAmount", () => {
	// formatMoney keeps the code and the number together with U+00A0.
	it("prints a refund with a minus sign, the way a statement does", () => {
		expect(
			signedAmount({ type: "REFUND", amount: 531_250, currency: "KES" }),
		).toBe("−KES\u00a05,312.50");
		expect(
			signedAmount({ type: "PAYMENT", amount: 531_250, currency: "KES" }),
		).toBe("KES\u00a05,312.50");
	});
});
