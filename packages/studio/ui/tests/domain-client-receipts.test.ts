import { afterEach, describe, expect, it, vi } from "vitest";

import type { ConnectorClient } from "../src/lib/connector";
import { createDomainClient, DomainLaneError } from "../src/lib/domain-client";

const PAIRING = { token: "tok-abcdef0123456789", port: 4983 };

const CONNECTOR: ConnectorClient = {
	id: "4983:tok-abcd",
	baseUrl: "http://127.0.0.1:4983",
	target: "http://127.0.0.1:4983",
	handshake: () =>
		Promise.reject(new Error("the receipt calls never handshake")),
};

const RECEIPT_ID = "0199a0a0-0000-7000-8000-000000000071";
const OTHER_ID = "0199a0a0-0000-7000-8000-000000000072";
const BASE = "http://127.0.0.1:4983/api/studio/domain/receipts";

const RECEIPT = {
	id: RECEIPT_ID,
	status: "SETTLED",
	match: "matched",
	provider: "DARAJA",
	network: "mpesa",
	networkName: "M-Pesa",
	receiptNumber: "TJK4H7Q2XP",
	accountReference: "INV-0042",
	amount: 150_000,
	currency: "KES",
	assetId: "KES",
	assetAmount: "150000",
	assetSymbol: "KES",
	assetDecimals: 2,
	reviewReason: null,
	payer: { type: "phone", display: "254712***678" },
	payerIdentifier: "254712***678",
	paymentLine: { text: "M-Pesa TJK4H7Q2XP", explorerUrl: null },
	payerName: "Jane Wanjiru",
	payerPhone: "254712***678",
	payerPhoneMasked: true,
	paybill: "600999",
	account: "600999",
	invoiceId: "in_0199a0a0-0000-7000-8000-000000000042",
	invoiceNumber: "INV-0042",
	paymentIntentId: null,
	transactionId: "txn_0199a0a0-0000-7000-8000-000000000043",
	customerId: "cus_0199a0a0-0000-7000-8000-000000000044",
	customerName: "Jane Wanjiru",
	matchReason: null,
	screening: null,
	unappliedAmount: 0,
	callbackId: null,
	occurredAt: "2026-09-01T09:30:00.000Z",
	receivedAt: "2026-09-01T09:30:00.000Z",
	createdAt: "2026-09-01T09:30:02.000Z",
};

type JsonValue =
	| string
	| number
	| boolean
	| null
	| readonly JsonValue[]
	| { readonly [key: string]: JsonValue };

const answer = (body: JsonValue, status = 200): Response =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});

const rejectedError = async <T>(promise: Promise<T>): Promise<Error> => {
	try {
		await promise;
	} catch (cause) {
		if (cause instanceof Error) return cause;
		throw new Error(`expected rejection with Error, got ${String(cause)}`);
	}
	throw new Error("expected promise to reject");
};

const stubFetch = (response: Response) => {
	const calls: [string, RequestInit][] = [];
	vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
		calls.push([url, init]);
		return Promise.resolve(response.clone());
	});
	return calls;
};

const onlyCall = (calls: [string, RequestInit][]): [string, RequestInit] => {
	expect(calls).toHaveLength(1);
	const [call] = calls;
	if (call === undefined)
		throw new Error("the domain client never called fetch");
	return call;
};

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("domain client receipts", () => {
	it("lists receipts with no query string when the query is empty", async () => {
		const page = { data: [RECEIPT], hasMore: false };
		const calls = stubFetch(answer(page));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(client.listReceipts({})).resolves.toEqual(page);
		const [url] = onlyCall(calls);
		expect(url).toBe(BASE);
	});

	it("encodes the match filter, search and a forward cursor", async () => {
		const calls = stubFetch(answer({ data: [], hasMore: false }));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await client.listReceipts({
			limit: 25,
			startingAfter: RECEIPT_ID,
			match: "unmatched",
			search: "TJK4 H7",
		});
		const [url] = onlyCall(calls);
		const parsed = new URL(url);
		expect(`${parsed.origin}${parsed.pathname}`).toBe(BASE);
		expect(parsed.searchParams.get("limit")).toBe("25");
		expect(parsed.searchParams.get("starting_after")).toBe(RECEIPT_ID);
		expect(parsed.searchParams.has("ending_before")).toBe(false);
		expect(parsed.searchParams.get("match")).toBe("unmatched");
		expect(parsed.searchParams.get("search")).toBe("TJK4 H7");
	});

	it("encodes a backward cursor and drops a blank search", async () => {
		const calls = stubFetch(answer({ data: [], hasMore: true }));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await client.listReceipts({
			endingBefore: OTHER_ID,
			match: "claimed",
			search: "   ",
		});
		const [url] = onlyCall(calls);
		const parsed = new URL(url);
		expect(parsed.searchParams.get("ending_before")).toBe(OTHER_ID);
		expect(parsed.searchParams.has("starting_after")).toBe(false);
		expect(parsed.searchParams.get("match")).toBe("claimed");
		expect(parsed.searchParams.has("search")).toBe(false);
	});

	it("refuses a list whose rows break the receipt shape", async () => {
		stubFetch(
			answer({ data: [{ ...RECEIPT, match: "settled" }], hasMore: false }),
		);
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(client.listReceipts({})).rejects.toMatchObject({
			kind: "protocol",
		});
	});

	it("reads a receipt with its M-Pesa fields and raw payload", async () => {
		const detail = {
			receipt: {
				...RECEIPT,
				receiverReference: null,
				externalReference: null,
				balanceAfter: "1500.00",
				providerTime: "20260901123000",
				updatedAt: "2026-09-01T09:30:05.000Z",
			},
			hintingAttempts: [],
			suggestedMatches: { late: [], short: [] },
			resolution: null,
			canReassignCredit: false,
			unresolvedOver7Days: false,
			raw: { callback: {}, payload: { TransID: "TJK4H7Q2XP" } },
		};
		const calls = stubFetch(answer(detail));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(client.getReceipt(RECEIPT_ID)).resolves.toEqual(detail);
		const [url] = onlyCall(calls);
		expect(url).toBe(`${BASE}/${encodeURIComponent(RECEIPT_ID)}`);
	});

	it("encodes review_reason and posts resolve and reassign_credit mutations", async () => {
		const listCalls = stubFetch(answer({ data: [], hasMore: false }));
		const client = createDomainClient(CONNECTOR, PAIRING);
		await client.listReceipts({ reviewReason: "low_value" });
		const [listUrl] = onlyCall(listCalls);
		expect(new URL(listUrl).searchParams.get("review_reason")).toBe(
			"low_value",
		);

		const detail = {
			receipt: {
				...RECEIPT,
				status: "IGNORED",
				match: "ignored",
				receiverReference: null,
				externalReference: null,
				balanceAfter: null,
				providerTime: "20260901123000",
				updatedAt: "2026-09-01T09:30:05.000Z",
			},
			hintingAttempts: [],
			suggestedMatches: { late: [], short: [] },
			resolution: {
				action: "ignore",
				actor: "ops@example.com",
				note: "Dust transfer",
				resolvedAt: "2026-09-01T09:30:05.000Z",
				paymentAttemptId: null,
				customerId: null,
				overrideScreening: false,
				confirmCompetingHints: false,
				transferPredatesAttempt: false,
			},
			canReassignCredit: false,
			unresolvedOver7Days: false,
			raw: {},
		};
		const resolveCalls = stubFetch(answer(detail));
		await expect(
			client.resolveReceipt(RECEIPT_ID, {
				idempotencyKey: "studio-resolve-1",
				actor: "ops@example.com",
				action: "ignore",
				note: "Dust transfer",
			}),
		).resolves.toEqual(detail);
		const [resolveUrl, resolveInit] = onlyCall(resolveCalls);
		expect(resolveUrl).toBe(
			`${BASE}/${encodeURIComponent(RECEIPT_ID)}/resolve`,
		);
		expect(resolveInit.method).toBe("POST");

		const reassignCalls = stubFetch(answer(detail));
		await expect(
			client.reassignReceiptCredit(RECEIPT_ID, {
				idempotencyKey: "studio-reassign-1",
				actor: "ops@example.com",
				note: "Wrong customer",
				customerId: "cus_0199a0a0-0000-7000-8000-000000000099",
			}),
		).resolves.toEqual(detail);
		const [reassignUrl, reassignInit] = onlyCall(reassignCalls);
		expect(reassignUrl).toBe(
			`${BASE}/${encodeURIComponent(RECEIPT_ID)}/reassign_credit`,
		);
		expect(reassignInit.method).toBe("POST");
	});

	it("explains a missing receipt as not found", async () => {
		stubFetch(
			answer(
				{ code: "unknown_receipt", message: `No receipt ${RECEIPT_ID}.` },
				404,
			),
		);
		const client = createDomainClient(CONNECTOR, PAIRING);

		const error = await rejectedError(client.getReceipt(RECEIPT_ID));

		expect(error).toBeInstanceOf(DomainLaneError);
		expect(error).toMatchObject({ code: "unknown_receipt", status: 404 });
	});
});
