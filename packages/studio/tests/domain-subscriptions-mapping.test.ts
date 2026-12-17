import { afterEach, describe, expect, it, vi } from "vitest";

import {
	DOMAIN_ERROR_STATUS,
	toSubscriptionDomainError,
} from "../src/lanes/domain/errors";
import {
	customerMatchesTerm,
	planOf,
	toSubscriptionSummary,
} from "../src/lanes/domain/read";
import type {
	SdkPrice,
	SdkSubscription,
	SdkSubscriptionItem,
} from "../src/lanes/domain/read";

const CREATED = 1_700_000_000;

const price = (id: string, productId: string): SdkPrice => ({
	id,
	product_id: productId,
	unit_amount: 2_500,
	currency: "KES",
	type: "RECURRING",
	pricing_model: "PER_UNIT",
	billing_interval: "MONTH",
	billing_interval_count: 1,
	active: true,
	archived_at: null,
	created_at: CREATED,
});

const item = (
	id: string,
	productId: string,
	createdAt: number,
): SdkSubscriptionItem => ({
	id,
	price: price(`price_${id}`, productId),
	quantity: 1,
	created_at: createdAt,
});

const subscription: SdkSubscription = {
	id: "sub_0199a0a0-0000-7000-8000-000000000001",
	customer_id: "cus_0199a0a0-0000-7000-8000-000000000002",
	status: "ACTIVE",
	items: [],
	collection_method: "CHARGE_AUTOMATICALLY",
	cancel_at_period_end: false,
	canceled_at: null,
	current_period_start: CREATED,
	current_period_end: CREATED + 30 * 86_400,
	billing_cycle_anchor: CREATED,
	billing_time_zone: "Africa/Nairobi",
	trial_start: null,
	trial_end: null,
	ended_at: null,
	paused_at: null,
	resumes_at: null,
	days_until_due: null,
	created_at: CREATED,
};

describe("toSubscriptionSummary", () => {
	it("reads the plan off the item added first, whatever order the finder answers in", () => {
		const summary = toSubscriptionSummary(
			{
				...subscription,
				items: [
					item("si_b", "prod_seats", CREATED + 60),
					item("si_c", "prod_extra", CREATED),
					item("si_a", "prod_growth", CREATED),
				],
			},
			"Ada Lovelace",
			new Map([
				["prod_growth", "Growth"],
				["prod_seats", "Seats"],
			]),
		);

		expect(summary.plan).toEqual({
			productName: "Growth",
			unitAmount: 2_500,
			quantity: 1,
			amount: 7_500,
			itemCount: 3,
			usageOnly: false,
			currency: "KES",
			interval: "MONTH",
			intervalCount: 1,
		});
		expect(summary).toMatchObject({
			customerName: "Ada Lovelace",
			canceledAt: null,
			trialEnd: null,
			currentPeriodStart: "2023-11-14T22:13:20.000Z",
			currentPeriodEnd: "2023-12-14T22:13:20.000Z",
			createdAt: "2023-11-14T22:13:20.000Z",
		});
	});

	it("has no plan without items", () => {
		expect(toSubscriptionSummary(subscription, null, new Map()).plan).toBe(
			null,
		);
	});
});

const priced = (
	id: string,
	overrides: Partial<SdkPrice>,
	quantity: number,
	createdAt = CREATED,
): SdkSubscriptionItem => ({
	id,
	price: { ...price(`price_${id}`, "prod_growth"), ...overrides },
	quantity,
	created_at: createdAt,
});

describe("planOf", () => {
	const names = new Map([["prod_growth", "Growth"]]);

	it("totals packages in the subscription currency and preserves the raw quantity", () => {
		const packagePrice = {
			pricing_model: "PACKAGE",
			unit_amount: 10_000,
			transform_quantity: { divide_by: 100, round: "NEAREST" },
			currency_options: { USD: { unit_amount: 800 } },
		};
		const summary = toSubscriptionSummary(
			{
				...subscription,
				currency: "USD",
				items: [
					priced("si_a", packagePrice, 120),
					priced("si_b", packagePrice, 150),
				],
			},
			null,
			names,
		);
		expect(summary.plan).toMatchObject({
			quantity: 120,
			billedQuantity: 1,
			unitAmount: 800,
			currency: "USD",
			amount: 2_400,
		});
	});

	it("charges quantity × unit amount for one item", () => {
		expect(
			planOf([priced("si_a", { unit_amount: 1_200_000 }, 3)], names),
		).toMatchObject({
			amount: 3_600_000,
			quantity: 3,
			unitAmount: 1_200_000,
			itemCount: 1,
		});
	});

	it("sums every item billed in the first item's currency and cadence", () => {
		const plan = planOf(
			[
				priced("si_a", { unit_amount: 150_000 }, 1),
				priced("si_b", { unit_amount: 50_000 }, 2, CREATED + 60),
				priced(
					"si_c",
					{ unit_amount: 999_900, billing_interval: "YEAR" },
					1,
					CREATED + 120,
				),
			],
			names,
		);
		expect(plan).toMatchObject({
			amount: 250_000,
			itemCount: 2,
			interval: "MONTH",
		});
	});

	it("has no amount when a summed price is tiered, and no plan without items", () => {
		const items = [
			priced("si_a", { unit_amount: 150_000 }, 1),
			priced("si_b", { unit_amount: null }, 4, CREATED + 60),
		];
		expect(planOf(items, names)?.amount).toBeNull();
		expect(planOf([], names)).toBeNull();
	});

	it("leaves metered items out of the total, as renewal does", () => {
		const plan = planOf(
			[
				priced("si_a", { unit_amount: 150_000 }, 2),
				priced("si_b", { unit_amount: 50, type: "METERED" }, 1, CREATED + 60),
			],
			names,
		);
		expect(plan).toMatchObject({
			amount: 300_000,
			itemCount: 1,
			usageOnly: false,
		});
	});

	it("anchors the plan on the first licensed item when a metered one comes first", () => {
		const plan = planOf(
			[
				priced(
					"si_m",
					{ unit_amount: 50, type: "METERED", product_id: "prod_usage" },
					1,
				),
				priced("si_a", { unit_amount: 1_000 }, 1, CREATED + 60),
				priced(
					"si_b",
					{ unit_amount: 500, product_id: "prod_seats" },
					2,
					CREATED + 120,
				),
			],
			new Map([
				["prod_usage", "API calls"],
				["prod_growth", "Growth"],
				["prod_seats", "Seats"],
			]),
		);
		expect(plan).toMatchObject({
			productName: "Growth",
			unitAmount: 1_000,
			quantity: 1,
			amount: 2_000,
			itemCount: 2,
			usageOnly: false,
		});
	});

	it("marks a plan of only metered items as usage only, not tiered", () => {
		expect(
			planOf(
				[
					priced("si_m", { unit_amount: 50, type: "METERED" }, 1),
					priced("si_n", { unit_amount: 20, type: "METERED" }, 1, CREATED + 60),
				],
				names,
			),
		).toMatchObject({
			productName: "Growth",
			unitAmount: 50,
			amount: null,
			itemCount: 0,
			usageOnly: true,
		});
		expect(
			planOf(
				[
					priced("si_a", { unit_amount: 150_000 }, 1),
					priced("si_b", { unit_amount: null }, 4, CREATED + 60),
				],
				names,
			)?.usageOnly,
		).toBe(false);
	});
});

describe("customerMatchesTerm", () => {
	const grace = {
		email: "grace.chebet@acme.test",
		phone_number: "+254700000001",
		first_name: "Grace",
		last_name: "Chebet",
	};

	it("finds a person by their full name across two columns, and needs every word", () => {
		expect(customerMatchesTerm(grace, "Grace Chebet")).toBe(true);
		expect(customerMatchesTerm(grace, "  grace   chebet ")).toBe(true);
		expect(customerMatchesTerm(grace, "Grace Wanjiru")).toBe(false);
	});

	it("matches one word in any column, and a phone with or without +", () => {
		for (const term of ["chebet", "acme.test", "254700000001", "+254700000001"])
			expect(customerMatchesTerm(grace, term)).toBe(true);
	});
});

const refusal = (
	statusCode: number,
	errorCode: string,
	message: string,
): Error =>
	Object.assign(new Error(message), {
		name: "ENDPOINT_ERROR",
		cause: Object.assign(new Error(message), { statusCode, errorCode }),
	});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("toSubscriptionDomainError", () => {
	it("re-codes each subscription refusal, keeps the api's sentence and answers its status", () => {
		const cases: Array<[number, string, string, number]> = [
			[404, "SUBSCRIPTION_NOT_FOUND", "unknown_subscription", 404],
			[400, "INVALID_STATUS_TRANSITION", "subscription_status_changed", 409],
			[409, "INVALID_STATUS_TRANSITION", "subscription_status_changed", 409],
			[400, "SUBSCRIPTION_ALREADY_PAUSED", "subscription_status_changed", 409],
			[400, "SUBSCRIPTION_NOT_PAUSED", "subscription_status_changed", 409],
			[400, "SUBSCRIPTION_NOT_ACTIVE", "subscription_status_changed", 409],
			[
				400,
				"SUBSCRIPTION_ALREADY_CANCELED",
				"subscription_already_canceled",
				409,
			],
			[
				400,
				"PRORATION_CREDIT_NOT_SUPPORTED",
				"proration_credit_not_supported",
				400,
			],
			[409, "PAYMENT_IN_PROGRESS", "payment_in_progress", 409],
			[400, "VALIDATION_ERROR", "invalid_input", 400],
		];
		for (const [status, sdkCode, laneCode, answered] of cases) {
			const error = toSubscriptionDomainError(
				refusal(status, sdkCode, `sentence for ${sdkCode}`),
			);
			expect(error.code, `${status} ${sdkCode}`).toBe(laneCode);
			expect(error.message, sdkCode).toBe(`sentence for ${sdkCode}`);
			expect(DOMAIN_ERROR_STATUS[error.code], sdkCode).toBe(answered);
		}
	});

	it("leaves a refusal it does not know to the shared translation", () => {
		expect(
			toSubscriptionDomainError(
				refusal(404, "CUSTOMER_NOT_FOUND", "No customer found with id: 'x'"),
			).code,
		).toBe("unknown_customer");
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(toSubscriptionDomainError(new Error("connection reset")).code).toBe(
			"write_failed",
		);
		expect(log).toHaveBeenCalledWith("studio domain lane: connection reset");
	});
});
