import { ApiError, EndpointError } from "@senly/errors";
import { describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	retrieveCustomerState,
	retrieveCustomerStateByExternalId,
} from "@/core/api/routes/customers/index";
import {
	type BenefitGrantResponse,
	type BenefitResponse,
	type CustomerResponse,
	customerStateSchema,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { partialFake } from "@/test-support/partial-fake";

const CUSTOMER_ID = "cus_01923f3a-7c2e-7000-8000-000000000001";
const BENEFIT_ID = "ben_01923f3a-7c2e-7000-8000-000000000002";
const GRANT_ID = "bgr_01923f3a-7c2e-7000-8000-000000000003";
const PAYMENT_INTENT_ID = "pi_01923f3a-7c2e-7000-8000-000000000004";

const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

const customer: CustomerResponse = {
	id: CUSTOMER_ID,
	object: "customer",
	phone_number: null,
	first_name: "Ada",
	last_name: null,
	email: "customer@example.com",
	external_id: "auth0|123",
	time_zone: null,
	account_reference: null,
	default_payment_method: null,
	mode: "test",
	test_clock_id: null,
	balances: {},
	deleted: false,
	deleted_at: null,
	metadata: {},
	created_at: 1_700_000_000,
	updated_at: null,
};

const benefit: BenefitResponse = {
	id: BENEFIT_ID,
	object: "benefit",
	type: "CUSTOM",
	name: "Priority support",
	slug: "priority-support",
	description: null,
	properties: {},
	active: true,
	metadata: null,
	created_at: 1_700_000_000,
	updated_at: null,
};

const grant: BenefitGrantResponse = {
	id: GRANT_ID,
	object: "benefit_grant",
	benefit_id: BENEFIT_ID,
	customer_id: CUSTOMER_ID,
	subscription_id: null,
	payment_intent_id: PAYMENT_INTENT_ID,
	subscription_seat_id: null,
	status: "GRANTED",
	granted_at: 1_700_000_100,
	revoked_at: null,
	expires_at: null,
	properties: { note: "Support" },
	error: null,
	metadata: null,
	created_at: 1_700_000_100,
	updated_at: null,
};

const buildContext = (
	internalAdapter: Partial<PaymentContext["internalAdapter"]>,
) =>
	partialFake<PaymentContext>({
		options: { version: "2026-11-26" },
		version: "2026-11-26",
		appName: "test",
		baseURL: "https://merchant.example.com",
		internalAdapter: {
			findCustomerStateVersion: async (id: string) =>
				id === CUSTOMER_ID ? 7 : null,
			findCustomerById: async (id: string) =>
				id === CUSTOMER_ID ? customer : null,
			findGrantedBenefitGrantsByCustomer: async () => [grant],
			findBenefitsByIds: async () => [benefit],
			findSubscriptionPeriodsByIds: async () => [],
			findLicenseKeysByGrants: async () => [],
			findBenefitFilesByBenefits: async () => [],
			findBenefitFulfillmentsByGrants: async () => [],
			findBenefitOauthLinkProviders: async () => [],
			findMetersBySlugs: async () => [],
			findMeterCreditBalances: async () => [],
			findEntitlementOverridesByCustomer: async () => [],
			findMeterCreditsByGrants: async () => [],
			findUsageLimits: async () => [],
			findLimitUsageByCustomer: async () => [],
			...internalAdapter,
		},
		runtimeEvents: { emit: <T>(value: T) => value },
	});

const expectApiError = async <T>(
	operation: () => Promise<T>,
): Promise<ApiError> => {
	try {
		await operation();
	} catch (error) {
		const cause = error instanceof EndpointError ? error.cause : error;
		expect(cause).toBeInstanceOf(ApiError);
		if (!(cause instanceof ApiError)) {
			throw new Error("expected an ApiError");
		}
		return cause;
	}
	throw new Error("expected the endpoint to throw");
};

const expectedBenefits = [
	{
		benefit_id: BENEFIT_ID,
		slug: "priority-support",
		name: "Priority support",
		type: "CUSTOM",
		grants: [
			{
				id: GRANT_ID,
				granted_at: 1_700_000_100,
				properties: { note: "Support" },
				source: { kind: "payment", payment_intent_id: PAYMENT_INTENT_ID },
			},
		],
	},
];

describe("GET /customers/:id/state", () => {
	test("returns the state", async () => {
		// SAFETY: asResponse: true makes the better-call endpoint resolve to a Response.
		const response = (await retrieveCustomerState(rateLimiters)({
			body: {},
			params: { id: CUSTOMER_ID },
			context: buildContext({}),
			asResponse: true,
		})) as Response;

		expect(response.status).toBe(200);
		const body = customerStateSchema.parse(await response.json());
		expect(body).toMatchObject({
			object: "customer_state",
			customer_id: CUSTOMER_ID,
			version: 7,
			benefits: expectedBenefits,
		});
		expect(body.generated_at).toEqual(expect.any(Number));
	});

	test("404 for an unknown id", async () => {
		const error = await expectApiError(() =>
			retrieveCustomerState(rateLimiters)({
				body: {},
				params: { id: "cus_01923f3a-7c2e-7000-8000-0000000000ff" },
				context: buildContext({}),
				asResponse: true,
			}),
		);

		expect(Number(error.statusCode)).toBe(404);
		expect(error.errorCode).toBe("CUSTOMER_NOT_FOUND");
	});
});

describe("GET /customers/external/:external_id/state", () => {
	const lookups = (received: string[]) =>
		buildContext({
			findCustomerByExternalId: async (externalId: string) => {
				received.push(externalId);
				return customer;
			},
		});

	const httpRequest = (encodedExternalId: string) =>
		new Request(
			`https://merchant.example.com/api/billing/customers/external/${encodedExternalId}/state`,
		);

	test("decodes a percent-encoded external id from an HTTP request", async () => {
		const received: string[] = [];
		// SAFETY: asResponse: true makes the better-call endpoint resolve to a Response.
		const response = (await retrieveCustomerStateByExternalId(rateLimiters)({
			body: {},
			params: { external_id: "auth0%7C123" },
			request: httpRequest("auth0%7C123"),
			context: lookups(received),
			asResponse: true,
		})) as Response;

		expect(response.status).toBe(200);
		expect(received).toEqual(["auth0|123"]);
	});

	test("keeps an HTTP external id that is not valid percent-encoding", async () => {
		const received: string[] = [];
		await retrieveCustomerStateByExternalId(rateLimiters)({
			body: {},
			params: { external_id: "100%" },
			request: httpRequest("100%"),
			context: lookups(received),
			asResponse: true,
		});

		expect(received).toEqual(["100%"]);
	});

	test("keeps an in-process external id raw", async () => {
		const received: string[] = [];
		await retrieveCustomerStateByExternalId(rateLimiters)({
			body: {},
			params: { external_id: "a%20b" },
			context: lookups(received),
			asResponse: true,
		});

		expect(received).toEqual(["a%20b"]);
	});

	test("404 for an unknown external id", async () => {
		const error = await expectApiError(() =>
			retrieveCustomerStateByExternalId(rateLimiters)({
				body: {},
				params: { external_id: "missing" },
				context: buildContext({ findCustomerByExternalId: async () => null }),
				asResponse: true,
			}),
		);

		expect(Number(error.statusCode)).toBe(404);
		expect(error.errorCode).toBe("CUSTOMER_NOT_FOUND");
	});
});
