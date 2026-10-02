/**
 * The subscription additions to the domain lane's wire contract, as pure zod:
 * the list query's bounds, filters, cursors and round-trip, the three action
 * bodies, and the cancel answer's credit.
 */
import { describe, expect, it } from "vitest";

import {
	decodeSubscriptionListQuery,
	encodeSubscriptionListQuery,
	subscriptionCancelInputSchema,
	subscriptionCancelResultSchema,
	subscriptionIdSchema,
	subscriptionPauseInputSchema,
	subscriptionResumeInputSchema,
	type SubscriptionSummary,
} from "../src/lanes/domain/contract";

const SUBSCRIPTION_ID = "sub_01234567-89ab-cdef-0123-456789abcdef";
const OTHER_SUBSCRIPTION_ID = "sub_fedcba98-7654-3210-fedc-ba9876543210";
const CUSTOMER_ID = "cus_01234567-89ab-cdef-0123-456789abcdef";
const INVOICE_ID = "in_01234567-89ab-cdef-0123-456789abcdef";

const decode = (query: string) =>
	decodeSubscriptionListQuery(new URLSearchParams(query));

describe("subscription ids", () => {
	it("accepts sub_<uuid> and refuses another prefix or a bare uuid", () => {
		expect(subscriptionIdSchema.safeParse(SUBSCRIPTION_ID).success).toBe(true);
		expect(subscriptionIdSchema.safeParse(CUSTOMER_ID).success).toBe(false);
		expect(
			subscriptionIdSchema.safeParse("01234567-89ab-cdef-0123-456789abcdef")
				.success,
		).toBe(false);
	});
});

describe("subscription list query", () => {
	it("defaults the limit and decodes both filters", () => {
		const parsed = decode(`status=PAST_DUE&customer=${CUSTOMER_ID}`);
		expect(parsed.success).toBe(true);
		expect(parsed.data).toEqual({
			limit: 50,
			status: "PAST_DUE",
			customer: CUSTOMER_ID,
		});
	});

	it("holds the limit to 1..100 and refuses one that is not a number", () => {
		expect(decode("limit=1").data?.limit).toBe(1);
		expect(decode("limit=100").data?.limit).toBe(100);
		for (const query of ["limit=0", "limit=101", "limit=ten", "limit=2.5"]) {
			expect(decode(query).success, query).toBe(false);
		}
	});

	it("refuses an unknown status and ids of the wrong resource", () => {
		for (const query of [
			"status=ENDED",
			"status=active",
			`customer=${SUBSCRIPTION_ID}`,
			`starting_after=${CUSTOMER_ID}`,
			`ending_before=${INVOICE_ID}`,
		]) {
			expect(decode(query).success, query).toBe(false);
		}
	});

	it("refuses both cursors at once", () => {
		const parsed = decode(
			`starting_after=${SUBSCRIPTION_ID}&ending_before=${OTHER_SUBSCRIPTION_ID}`,
		);
		expect(parsed.success).toBe(false);
		expect(parsed.error?.issues[0]?.message).toContain("mutually exclusive");
	});

	it("round-trips every field through encode and decode", () => {
		for (const query of [
			{
				limit: 50,
				startingAfter: SUBSCRIPTION_ID,
				status: "CANCELED" as const,
				customer: CUSTOMER_ID,
			},
			{ limit: 10, endingBefore: OTHER_SUBSCRIPTION_ID },
		]) {
			const parsed = decode(encodeSubscriptionListQuery(query));
			expect(parsed.success).toBe(true);
			expect(parsed.data).toEqual(query);
		}
	});
});

describe("subscription action bodies", () => {
	it("needs both cancel flags as booleans", () => {
		expect(
			subscriptionCancelInputSchema.safeParse({
				atPeriodEnd: false,
				prorate: true,
			}).success,
		).toBe(true);
		for (const body of [
			{ atPeriodEnd: true },
			{ prorate: false },
			{ atPeriodEnd: "true", prorate: false },
		]) {
			expect(
				subscriptionCancelInputSchema.safeParse(body).success,
				JSON.stringify(body),
			).toBe(false);
		}
	});

	it("takes pause's three invoice behaviours and nothing else", () => {
		for (const invoices of ["draft", "void", "uncollectible"]) {
			expect(
				subscriptionPauseInputSchema.safeParse({ invoices }).success,
				invoices,
			).toBe(true);
		}
		for (const body of [
			{},
			{ invoices: "KEEP_AS_DRAFT" },
			{ invoices: "mark_uncollectible" },
		]) {
			expect(
				subscriptionPauseInputSchema.safeParse(body).success,
				JSON.stringify(body),
			).toBe(false);
		}
	});

	it("needs resume's billing choice as a boolean", () => {
		expect(
			subscriptionResumeInputSchema.safeParse({ billRestOfPeriod: false })
				.success,
		).toBe(true);
		for (const body of [{}, { billRestOfPeriod: "ALWAYS_INVOICE" }]) {
			expect(
				subscriptionResumeInputSchema.safeParse(body).success,
				JSON.stringify(body),
			).toBe(false);
		}
	});
});

describe("subscription cancel answer", () => {
	const subscription: SubscriptionSummary = {
		id: SUBSCRIPTION_ID,
		customerId: CUSTOMER_ID,
		customerName: "Wanjiru Kamau",
		status: "CANCELED",
		plan: {
			productName: "Growth",
			unitAmount: 250_000,
			quantity: 1,
			amount: 250_000,
			itemCount: 1,
			usageOnly: false,
			currency: "KES",
			interval: "MONTH",
			intervalCount: 1,
		},
		collectionMethod: "CHARGE_AUTOMATICALLY",
		cancelAtPeriodEnd: false,
		canceledAt: "2026-09-27T10:00:00.000Z",
		currentPeriodStart: "2026-09-01T00:00:00.000Z",
		currentPeriodEnd: "2026-10-01T00:00:00.000Z",
		trialEnd: null,
		createdAt: "2026-08-01T00:00:00.000Z",
	};

	it("carries a credit that names its invoice, or null", () => {
		const credit = {
			invoiceId: INVOICE_ID,
			invoiceNumber: "INV-1001",
			amount: 36_000,
			currency: "KES",
		};
		expect(
			subscriptionCancelResultSchema.safeParse({ subscription, credit })
				.success,
		).toBe(true);
		expect(
			subscriptionCancelResultSchema.safeParse({ subscription, credit: null })
				.success,
		).toBe(true);
		for (const bad of [
			{ ...credit, invoiceId: SUBSCRIPTION_ID },
			{ ...credit, amount: 1.5 },
		]) {
			expect(
				subscriptionCancelResultSchema.safeParse({ subscription, credit: bad })
					.success,
				JSON.stringify(bad),
			).toBe(false);
		}
	});

	it("refuses a subscription whose status the SDK does not have", () => {
		expect(
			subscriptionCancelResultSchema.safeParse({
				subscription: { ...subscription, status: "ENDED" },
				credit: null,
			}).success,
		).toBe(false);
	});

	it("reads a plan from a connector that predates its totals as the first item's unit price", () => {
		const olderPlan = {
			productName: "Growth",
			unitAmount: 900,
			currency: "KES",
			interval: "MONTH",
			intervalCount: 1,
		};
		const parsed = subscriptionCancelResultSchema.parse({
			subscription: { ...subscription, plan: olderPlan },
			credit: null,
		});
		expect(parsed.subscription.plan).toEqual({
			...olderPlan,
			quantity: 1,
			amount: 900,
			itemCount: 1,
			usageOnly: false,
		});
	});
});
