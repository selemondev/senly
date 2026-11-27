import { ApiError, EndpointError } from "@senly/errors";
import { SubscriptionStatus } from "@senly/shared";
import { describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	createCustomer,
	deleteCustomer,
	listCustomers,
	updateCustomer,
} from "@/core/api/routes/customers/index";
import type { SubscriptionResponse } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";

const CUSTOMER_UUID = "01923f3a-7c2e-7000-8000-000000000001";
const CUSTOMER_ID = `cus_${CUSTOMER_UUID}`;
const PAYMENT_METHOD_ID = "pm_01923f3a-7c2e-7000-8000-000000000002";
const EVENT_ID = "evt_01923f3a-7c2e-7000-8000-000000000003";

const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as unknown as RateLimiters;

const customer = (externalId: string | null = "clerk_user_123") => ({
	id: CUSTOMER_ID,
	object: "customer" as const,
	phone_number: null,
	first_name: "Ada",
	last_name: null,
	email: "customer@example.com",
	external_id: externalId,
	time_zone: null,
	account_reference: null,
	default_payment_method: null,
	mode: "test" as const,
	test_clock_id: null,
	balances: {},
	deleted: false,
	deleted_at: null,
	metadata: {},
	created_at: 1_700_000_000,
	updated_at: null,
});

const event = {
	id: EVENT_ID,
	object: "event" as const,
	type: "customer.updated",
	data: {},
	object_type: "customer",
	object_id: CUSTOMER_ID,
	api_version: "2026-11-26",
	idempotency_key: null,
	delivery_count: 0,
	last_delivered_at: null,
	last_delivery_status: null,
	successful_deliveries: 0,
	failed_deliveries: 0,
	request_id: null,
	created_at: 1_700_000_000,
};

const buildContext = (
	internalAdapter: Partial<PaymentContext["internalAdapter"]>,
) => {
	const adapter = {
		transaction: async <T>(fn: (transaction: unknown) => Promise<T>) =>
			fn(adapter),
	};

	return {
		options: { version: "2026-11-26" },
		version: "2026-11-26",
		appName: "test",
		baseURL: "https://merchant.example.com",
		adapter,
		internalAdapter: {
			createEvent: async () => event,
			createAuditLog: async () => ({}),
			findWebhookDeliveriesByEvent: async () => [],
			...internalAdapter,
		},
		runtimeEvents: { emit: <T>(value: T) => value },
	} as unknown as PaymentContext;
};

describe("customer route field forwarding", () => {
	test("forwards external_id when creating a customer", async () => {
		let received: unknown;
		const endpoint = createCustomer(rateLimiters);
		const response = (await endpoint({
			body: {
				email: "customer@example.com",
				first_name: "Ada",
				external_id: "clerk_user_123",
			},
			context: buildContext({
				createCustomer: async (input) => {
					received = input;
					return customer(input.external_id ?? null);
				},
			}),
			asResponse: true,
		})) as Response;

		expect(response.status).toBe(201);
		expect(received).toMatchObject({ external_id: "clerk_user_123" });
	});

	test("forwards mutable identity and default payment method fields", async () => {
		let received: unknown;
		const endpoint = updateCustomer(rateLimiters);
		const response = (await endpoint({
			params: { id: CUSTOMER_ID },
			body: {
				external_id: null,
				default_payment_method: PAYMENT_METHOD_ID,
			},
			context: buildContext({
				findCustomerById: async () => customer(),
				updateCustomer: async (_id, input) => {
					received = input;
					return {
						...customer(null),
						default_payment_method: input.default_payment_method ?? null,
					};
				},
			}),
			asResponse: true,
		})) as Response;

		expect(response.status).toBe(200);
		expect(received).toEqual({
			email: undefined,
			first_name: undefined,
			last_name: undefined,
			phone_number: undefined,
			default_payment_method: PAYMENT_METHOD_ID,
			external_id: null,
			metadata: undefined,
		});
	});

	test("forwards external_id as an exact list filter", async () => {
		let received: unknown;
		const endpoint = listCustomers(rateLimiters);
		const response = (await endpoint({
			query: { external_id: "clerk_user_123" },
			context: buildContext({
				listCustomers: async (_limit, _after, _before, where) => {
					received = where;
					return {
						object: "list",
						data: [customer()],
						has_more: false,
					};
				},
			}),
			asResponse: true,
		})) as Response;

		expect(response.status).toBe(200);
		expect(received).toEqual({
			email: undefined,
			phone_number: undefined,
			external_id: "clerk_user_123",
		});
	});

	test.each([
		{ sent: "0", forwarded: 0 },
		{ sent: "100000", forwarded: 100_000 },
	])(
		"forwards balance_gt=$sent as the number $forwarded",
		async ({ sent, forwarded }) => {
			let received: { balance_gt?: number } | undefined;
			const endpoint = listCustomers(rateLimiters);
			const response = (await (endpoint as DirectEndpoint)({
				query: { balance_gt: sent },
				context: buildContext({
					listCustomers: async (_limit, _after, _before, where) => {
						received = where;
						return { object: "list", data: [], has_more: false };
					},
				}),
				asResponse: true,
			})) as Response;

			expect(response.status).toBe(200);
			expect(received?.balance_gt).toBe(forwarded);
		},
	);

	test("forwards test_clock_id as a list filter and refuses a malformed one", async () => {
		const clock = "clock_01923f3a-7c2e-7000-8000-000000000004";
		let received: { test_clock_id?: string } | undefined;
		const endpoint = listCustomers(rateLimiters);
		const response = (await endpoint({
			query: { test_clock_id: clock },
			context: buildContext({
				listCustomers: async (_limit, _after, _before, where) => {
					received = where;
					return { object: "list", data: [], has_more: false };
				},
			}),
			asResponse: true,
		})) as Response;

		expect(response.status).toBe(200);
		expect(received?.test_clock_id).toBe(clock);
		await expect(
			endpoint({
				query: { test_clock_id: "not-a-clock" },
				context: buildContext({}),
				asResponse: true,
			}),
		).rejects.toThrow();
	});

	test("refuses a negative balance_gt", async () => {
		const endpoint = listCustomers(rateLimiters);

		await expect(
			(endpoint as DirectEndpoint)({
				query: { balance_gt: "-1" },
				context: buildContext({}),
				asResponse: true,
			}),
		).rejects.toThrow();
	});
});

const subscriptionWith = (status: SubscriptionStatus) =>
	({
		id: "sub_01923f3a-7c2e-7000-8000-000000000004",
		status,
	}) as SubscriptionResponse;

const deleteWith = (statuses: SubscriptionStatus[]) => {
	const calls = { deleted: false };
	const context = buildContext({
		findCustomerById: async () => customer(),
		findSubscriptionsByCustomer: async (_customerId, status) =>
			statuses.flatMap((each) =>
				status === undefined || each === status ? [subscriptionWith(each)] : [],
			),
		deleteCustomer: async () => {
			calls.deleted = true;
			return { id: CUSTOMER_ID, object: "customer", deleted: true };
		},
	});
	return {
		calls,
		run: () =>
			deleteCustomer(rateLimiters)({
				body: {},
				params: { id: CUSTOMER_ID },
				context,
				asResponse: true,
			}),
	};
};

describe("customer delete", () => {
	test.each([
		SubscriptionStatus.INCOMPLETE,
		SubscriptionStatus.TRIALING,
		SubscriptionStatus.ACTIVE,
		SubscriptionStatus.PAST_DUE,
		SubscriptionStatus.UNPAID,
		SubscriptionStatus.PAUSED,
	])("refuses while a %s subscription has not ended", async (status) => {
		const { calls, run } = deleteWith([SubscriptionStatus.CANCELED, status]);

		const error = await run().then(
			() => null,
			(thrown: unknown) =>
				thrown instanceof EndpointError ? thrown.cause : thrown,
		);

		expect(error).toBeInstanceOf(ApiError);
		expect((error as ApiError).errorCode).toBe(
			"CUSTOMER_HAS_ACTIVE_SUBSCRIPTIONS",
		);
		expect((error as ApiError).message).toBe(
			"Cannot delete a customer with subscriptions that have not ended. Cancel those subscriptions first.",
		);
		expect(Number((error as ApiError).statusCode)).toBe(409);
		expect(calls.deleted).toBe(false);
	});

	test("deletes a customer whose subscriptions have all ended", async () => {
		const { calls, run } = deleteWith([
			SubscriptionStatus.CANCELED,
			SubscriptionStatus.INCOMPLETE_EXPIRED,
		]);

		const response = (await run()) as Response;

		expect(response.status).toBe(200);
		expect(calls.deleted).toBe(true);
	});
});
