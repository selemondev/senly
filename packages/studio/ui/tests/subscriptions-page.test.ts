import { afterEach, describe, expect, it, vi } from "vitest";

import type { ConnectorClient } from "../src/lib/connector";
import { ConnectorError } from "../src/lib/connector";
import { createDomainClient, DomainLaneError } from "../src/lib/domain-client";
import { isStaleSubscriptionWrite } from "../src/lib/domain-errors";
import {
	formatBilledAmount,
	formatBilledCadence,
	formatPlanAmount,
	periodEnd,
	planAmountTitle,
	subscriptionStatusNote,
} from "../src/routes/subscriptions/format";

const PAIRING = { token: "tok-abcdef0123456789", port: 4983 };

const CONNECTOR: ConnectorClient = {
	id: "4983:tok-abcd",
	baseUrl: "http://127.0.0.1:4983",
	target: "http://127.0.0.1:4983",
	handshake: () => Promise.reject(new Error("the client never handshakes")),
};

const BASE = "http://127.0.0.1:4983/api/studio/domain";
const ID = "sub_40050000-0000-4000-8000-000000000001";
const CUSTOMER = "cus_40010000-0000-4000-8000-000000000004";
const INVOICE = "in_40060000-0003-4000-8000-0000005b8d83";

const SUBSCRIPTION = {
	id: ID,
	customerId: CUSTOMER,
	customerName: "Amina Otieno",
	status: "ACTIVE",
	plan: {
		productName: "Starter",
		unitAmount: 150_000,
		currency: "KES",
		interval: "MONTH",
		intervalCount: 1,
	},
	collectionMethod: "CHARGE_AUTOMATICALLY",
	cancelAtPeriodEnd: false,
	canceledAt: null,
	currentPeriodStart: "2026-09-01T00:00:00.000Z",
	currentPeriodEnd: "2026-10-01T00:00:00.000Z",
	trialEnd: null,
	createdAt: "2026-06-01T00:00:00.000Z",
};

const answer = (body: unknown, status = 200): Response =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});

/** Stands in for the network and keeps every request the call made. */
const stubFetch = (response: Response) => {
	const calls: [string, RequestInit][] = [];
	vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
		calls.push([url, init]);
		return Promise.resolve(response.clone());
	});
	return calls;
};

/**
 * The one request the call made. Absent means the client never reached fetch,
 * which would otherwise read as a passing assertion against `undefined`.
 */
const onlyCall = (calls: [string, RequestInit][]): [string, RequestInit] => {
	expect(calls).toHaveLength(1);
	const [call] = calls;
	if (call === undefined) throw new Error("the client never called fetch");
	return call;
};

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("domain client subscriptions", () => {
	it("lists through the subscriptions route with every filter encoded", async () => {
		const calls = stubFetch(answer({ data: [SUBSCRIPTION], hasMore: true }));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(
			client.listSubscriptions({
				limit: 50,
				startingAfter: ID,
				status: "PAUSED",
				customer: CUSTOMER,
			}),
		).resolves.toMatchObject({ data: [{ id: ID }], hasMore: true });

		const sent = new URL(onlyCall(calls)[0]);
		expect(sent.pathname).toBe("/api/studio/domain/subscriptions");
		expect(Object.fromEntries(sent.searchParams)).toEqual({
			limit: "50",
			starting_after: ID,
			status: "PAUSED",
			customer: CUSTOMER,
		});
	});

	it("posts each status action to its own path with its body", async () => {
		const client = createDomainClient(CONNECTOR, PAIRING);
		const actions = [
			[
				() => client.keepSubscription(ID),
				"keep",
				{},
				{ ...SUBSCRIPTION, cancelAtPeriodEnd: false },
			],
			[
				() => client.pauseSubscription(ID, { invoices: "void" }),
				"pause",
				{ invoices: "void" },
				{ ...SUBSCRIPTION, status: "PAUSED" },
			],
			[
				() => client.resumeSubscription(ID, { billRestOfPeriod: true }),
				"resume",
				{ billRestOfPeriod: true },
				SUBSCRIPTION,
			],
		] as const;

		for (const [act, path, body, reply] of actions) {
			const calls = stubFetch(answer(reply));
			await expect(act()).resolves.toMatchObject({ id: ID });
			const [url, init] = onlyCall(calls);
			expect([url, init.method, JSON.parse(String(init.body))]).toEqual([
				`${BASE}/subscriptions/${ID}/${path}`,
				"POST",
				body,
			]);
		}
	});

	it("reads a cancel's credit off its answer", async () => {
		const credit = {
			invoiceId: INVOICE,
			invoiceNumber: "INV-1004",
			amount: 50_000,
			currency: "KES",
		};
		const calls = stubFetch(
			answer({
				subscription: { ...SUBSCRIPTION, status: "CANCELED" },
				credit,
			}),
		);
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(
			client.cancelSubscription(ID, { atPeriodEnd: false, prorate: true }),
		).resolves.toMatchObject({ subscription: { status: "CANCELED" }, credit });

		const [url, init] = onlyCall(calls);
		expect([url, init.method, JSON.parse(String(init.body))]).toEqual([
			`${BASE}/subscriptions/${ID}/cancel`,
			"POST",
			{ atPeriodEnd: false, prorate: true },
		]);
	});

	it("turns an unknown_subscription 404 into a DomainLaneError", async () => {
		stubFetch(
			answer(
				{ code: "unknown_subscription", message: "No such subscription." },
				404,
			),
		);
		const client = createDomainClient(CONNECTOR, PAIRING);

		const failure = await client.getSubscription(ID).catch((error) => error);
		expect(failure).toBeInstanceOf(DomainLaneError);
		expect(failure).toMatchObject({
			code: "unknown_subscription",
			status: 404,
		});
	});
});

describe("isStaleSubscriptionWrite", () => {
	it("reloads for a write the subscription's new status refused", () => {
		// A payment in flight can still change the status, so the page
		// reloads rather than invite the same action again.
		for (const code of [
			"subscription_status_changed",
			"subscription_already_canceled",
			"payment_in_progress",
		] as const) {
			expect(
				isStaleSubscriptionWrite(new DomainLaneError(code, "x", 409)),
			).toBe(true);
		}
	});

	it("leaves every other failure to the toast alone", () => {
		// A refused credit leaves the subscription as it was: the reader
		// unticks the credit and sends the same dialog again.
		for (const [code, status] of [
			["proration_credit_not_supported", 400],
			["invoice_status_changed", 409],
			["invalid_input", 400],
		] as const) {
			expect(
				isStaleSubscriptionWrite(new DomainLaneError(code, "x", status)),
			).toBe(false);
		}
		expect(
			isStaleSubscriptionWrite(new ConnectorError("unreachable", "x")),
		).toBe(false);
	});
});

const monthly = {
	unitAmount: 150_000,
	currency: "KES",
	interval: "MONTH",
	intervalCount: 1,
};

describe("formatBilledAmount", () => {
	it("names a tiered price instead of pricing it", () => {
		expect(formatBilledAmount({ ...monthly, unitAmount: null })).toBe("Tiered");
	});
});

describe("formatBilledCadence", () => {
	it("names how often the price bills", () => {
		expect(formatBilledCadence(monthly)).toBe("Every month");
		expect(formatBilledCadence({ ...monthly, intervalCount: 3 })).toBe(
			"Every 3 months",
		);
	});

	it("has no cadence for a price that does not recur", () => {
		expect(
			formatBilledCadence({ ...monthly, interval: null, intervalCount: null }),
		).toBeNull();
	});
});

const local = (y: number, m: number, d: number): string =>
	new Date(y, m, d, 12).toISOString();
const NOW = new Date(2026, 9, 1, 12);
const plan = {
	productName: "Pro",
	unitAmount: 450_000,
	quantity: 1,
	amount: 450_000,
	itemCount: 1,
	usageOnly: false,
	currency: "KES",
	interval: "MONTH",
	intervalCount: 1,
};

describe("formatPlanAmount", () => {
	it("joins the amount and its cadence", () => {
		expect(formatPlanAmount(plan)).toBe("KES\u00A04,500.00 / month");
		expect(formatPlanAmount({ ...plan, intervalCount: 3 })).toBe(
			"KES\u00A04,500.00 / 3 months",
		);
		expect(formatPlanAmount({ ...plan, interval: null })).toBe(
			"KES\u00A04,500.00",
		);
		expect(formatPlanAmount(null)).toBe("—");
	});
});

describe("formatPlanAmount with quantity and items", () => {
	it("bills the lane's total, not the first unit price, and names one it cannot price", () => {
		expect(
			formatPlanAmount({
				...plan,
				unitAmount: 1_200_000,
				quantity: 3,
				amount: 3_600_000,
			}),
		).toBe("KES\u00A036,000.00 / month");
		expect(formatPlanAmount({ ...plan, amount: null })).toBe("Tiered / month");
	});

	it("calls a plan of only metered items usage-based, not tiered", () => {
		const usage = {
			...plan,
			unitAmount: 50,
			quantity: 2,
			amount: null,
			itemCount: 0,
			usageOnly: true,
		};
		expect(formatPlanAmount(usage)).toBe("Usage-based");
		expect(planAmountTitle(usage)).toBeUndefined();
	});
});

describe("planAmountTitle", () => {
	it("explains a quantity and the other items", () => {
		expect(
			planAmountTitle({
				...plan,
				unitAmount: 1_200_000,
				quantity: 3,
				amount: 3_600_000,
			}),
		).toBe("3 × KES\u00A012,000.00");
		expect(planAmountTitle({ ...plan, itemCount: 2, amount: 500_000 })).toBe(
			"1 × KES\u00A04,500.00 + 1 more item",
		);
		expect(planAmountTitle({ ...plan, itemCount: 3, amount: 600_000 })).toBe(
			"1 × KES\u00A04,500.00 + 2 more items",
		);
	});

	it("says nothing for one item at quantity 1", () => {
		expect(planAmountTitle(plan)).toBeUndefined();
		expect(planAmountTitle(null)).toBeUndefined();
	});
});

describe("subscriptionStatusNote", () => {
	const row = {
		status: "ACTIVE" as const,
		cancelAtPeriodEnd: false,
		currentPeriodEnd: local(2026, 9, 24),
		trialEnd: null,
	};
	it("says when a cancelling subscription ends, then when a trial ends", () => {
		expect(
			subscriptionStatusNote({ ...row, cancelAtPeriodEnd: true }, NOW),
		).toBe("Cancels Oct 24");
		expect(
			subscriptionStatusNote(
				{ ...row, status: "TRIALING", trialEnd: local(2026, 9, 9) },
				NOW,
			),
		).toBe("Trial ends Oct 9");
		expect(subscriptionStatusNote(row, NOW)).toBeNull();
	});

	it("promises no cancel on a subscription that has already ended", () => {
		for (const status of ["CANCELED", "INCOMPLETE_EXPIRED"] as const) {
			expect(
				subscriptionStatusNote(
					{ ...row, status, cancelAtPeriodEnd: true },
					NOW,
				),
			).toBeNull();
		}
	});
});

describe("periodEnd", () => {
	const row = {
		status: "ACTIVE" as const,
		cancelAtPeriodEnd: false,
		canceledAt: null,
		currentPeriodEnd: local(2026, 9, 24),
	};
	it("labels the period end by what happens then", () => {
		expect(periodEnd(row)).toEqual({
			prefix: "Renews",
			at: row.currentPeriodEnd,
		});
		expect(periodEnd({ ...row, cancelAtPeriodEnd: true })?.prefix).toBe("Ends");
		expect(
			periodEnd({ ...row, status: "CANCELED", canceledAt: local(2026, 8, 2) }),
		).toEqual({
			prefix: "Ended",
			at: local(2026, 8, 2),
		});
		expect(periodEnd({ ...row, currentPeriodEnd: null })).toBeNull();
	});

	it("says Ended, not Renews, for an expired incomplete subscription", () => {
		expect(periodEnd({ ...row, status: "INCOMPLETE_EXPIRED" })).toEqual({
			prefix: "Ended",
			at: row.currentPeriodEnd,
		});
		expect(
			periodEnd({
				...row,
				status: "INCOMPLETE_EXPIRED",
				cancelAtPeriodEnd: true,
			})?.prefix,
		).toBe("Ended");
	});

	it("dates a period-end cancel by the period's end, not the request", () => {
		expect(
			periodEnd({
				...row,
				status: "CANCELED",
				cancelAtPeriodEnd: true,
				canceledAt: local(2026, 8, 2),
			}),
		).toEqual({ prefix: "Ended", at: row.currentPeriodEnd });
	});
});
