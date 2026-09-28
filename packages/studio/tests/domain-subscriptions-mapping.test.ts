/**
 * The subscription lane's own decisions, pure: which item names the plan,
 * the seconds-to-ISO edge, and which lane code each SDK refusal becomes.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
	DOMAIN_ERROR_STATUS,
	toSubscriptionDomainError,
} from "../src/lanes/domain/errors";
import { toSubscriptionSummary } from "../src/lanes/domain/read";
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

/** An `ApiError` as a callable rejects with it, one link deep. */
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

	it("lets one call site read a code its own way", () => {
		expect(
			toSubscriptionDomainError(
				refusal(400, "SUBSCRIPTION_NOT_ACTIVE", "not active"),
				{ SUBSCRIPTION_NOT_ACTIVE: "invalid_input" },
			).code,
		).toBe("invalid_input");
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
