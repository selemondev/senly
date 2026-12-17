import { createSenly } from "@senly/core";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { grantBenefitsForPurchase } from "@/core/benefits/grant-service";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

import {
	createDomainLane,
	domainRoutes,
	matchDomainRoute,
} from "../src/lanes/domain";
import type { CustomerState } from "../src/lanes/domain/contract";
import { DOMAIN_LANE_BASE } from "../src/lanes/domain/contract";
import type { DomainContext } from "../src/lanes/domain/read";
import { createMeter, customerState } from "../src/lanes/domain/write";
import type {
	DomainWriteCallable,
	DomainWriteCallables,
} from "../src/lanes/domain/write";
import { rejection } from "./support/rejection";

const CUSTOMER_ID = "cus_0199a0a0-0000-7000-8000-000000000071";
const SUBSCRIPTION_ID = "sub_0199a0a0-0000-7000-8000-000000000072";
const PAYMENT_INTENT_ID = "pi_0199a0a0-0000-7000-8000-000000000073";
const SUB_GRANT_ID = "bgr_0199a0a0-0000-7000-8000-000000000074";
const PAY_GRANT_ID = "bgr_0199a0a0-0000-7000-8000-000000000075";
const ben = (n: number) => `ben_0199a0a0-0000-7000-8000-00000000008${n}`;
const LICENSE_KEY_ID = "lk_0199a0a0-0000-7000-8000-000000000091";
const REVOKED_KEY_ID = "lk_0199a0a0-0000-7000-8000-000000000092";
const FILE_ID = "bfi_0199a0a0-0000-7000-8000-000000000093";

const SEPT = 1_788_220_800;
const OCT = 1_790_812_800;
const LATE_SEPT = 1_790_676_000;

const SUB_GRANT = {
	id: SUB_GRANT_ID,
	granted_at: SEPT,
	properties: { units: 1000 },
	source: {
		kind: "subscription",
		subscription_id: SUBSCRIPTION_ID,
		status: "ACTIVE",
		current_period_end: OCT,
		cancel_at_period_end: true,
	},
};
const PAY_GRANT = {
	id: PAY_GRANT_ID,
	granted_at: LATE_SEPT,
	properties: {},
	source: { kind: "payment", payment_intent_id: PAYMENT_INTENT_ID },
};

const STATE_ANSWER = {
	object: "customer_state",
	customer_id: CUSTOMER_ID,
	version: 4,
	generated_at: LATE_SEPT,
	benefits: [
		{
			benefit_id: ben(1),
			slug: "priority-support",
			name: "Priority support",
			grants: [PAY_GRANT],
			type: "CUSTOM",
		},
		{
			benefit_id: ben(2),
			slug: "beta-dashboard",
			name: "Beta dashboard",
			grants: [SUB_GRANT],
			type: "FEATURE_FLAG",
			flag: "beta_dashboard",
		},
		{
			benefit_id: ben(3),
			slug: "api-credits",
			name: "API credits",
			grants: [SUB_GRANT, PAY_GRANT],
			type: "CREDITS",
			meter_slug: "api-calls",
			units: 1000,
			available: 640,
			credits: [],
		},
		{
			benefit_id: ben(4),
			slug: "reader-license",
			name: "Reader license",
			grants: [PAY_GRANT],
			type: "LICENSE_KEYS",
			license_keys: [
				{
					id: LICENSE_KEY_ID,
					grant_id: PAY_GRANT_ID,
					display_key: "READER-****-7F3A",
					status: "GRANTED",
					expires_at: OCT,
				},
				{
					id: REVOKED_KEY_ID,
					grant_id: PAY_GRANT_ID,
					display_key: "READER-****-91C2",
					status: "REVOKED",
					expires_at: null,
				},
			],
		},
		{
			benefit_id: ben(5),
			slug: "handbook",
			name: "Handbook",
			grants: [PAY_GRANT],
			type: "FILE_DOWNLOADS",
			files: [{ id: FILE_ID, filename: "handbook.pdf", size: 2_048_000 }],
		},
		{
			benefit_id: ben(6),
			slug: "discord-role",
			name: "Discord role",
			grants: [SUB_GRANT],
			type: "DISCORD",
			fulfillments: [
				{ grant_id: SUB_GRANT_ID, status: "DELIVERED", linked: true },
			],
		},
		{
			benefit_id: ben(7),
			slug: "repo-access",
			name: "Repository access",
			grants: [SUB_GRANT],
			type: "GITHUB_REPOSITORY",
			fulfillments: [
				{ grant_id: SUB_GRANT_ID, status: "PENDING", linked: false },
			],
		},
		{
			benefit_id: ben(8),
			slug: "slack-channel",
			name: "Slack channel",
			grants: [PAY_GRANT],
			type: "SLACK_CONNECT",
			fulfillments: [
				{ grant_id: PAY_GRANT_ID, status: "FAILED", linked: true },
			],
		},
	],
};

const SUB_GRANT_STATE = {
	id: SUB_GRANT_ID,
	grantedAt: "2026-09-01T00:00:00.000Z",
	source: {
		kind: "subscription",
		subscriptionId: SUBSCRIPTION_ID,
		status: "ACTIVE",
		currentPeriodEnd: "2026-10-01T00:00:00.000Z",
		cancelAtPeriodEnd: true,
	},
} as const;
const PAY_GRANT_STATE = {
	id: PAY_GRANT_ID,
	grantedAt: "2026-09-29T10:00:00.000Z",
	source: { kind: "payment", paymentIntentId: PAYMENT_INTENT_ID },
} as const;

const STATE: CustomerState = {
	customerId: CUSTOMER_ID,
	version: 4,
	generatedAt: "2026-09-29T10:00:00.000Z",
	benefits: [
		{
			benefitId: ben(1),
			slug: "priority-support",
			name: "Priority support",
			grants: [PAY_GRANT_STATE],
			type: "CUSTOM",
		},
		{
			benefitId: ben(2),
			slug: "beta-dashboard",
			name: "Beta dashboard",
			grants: [SUB_GRANT_STATE],
			type: "FEATURE_FLAG",
			flag: "beta_dashboard",
		},
		{
			benefitId: ben(3),
			slug: "api-credits",
			name: "API credits",
			grants: [SUB_GRANT_STATE, PAY_GRANT_STATE],
			type: "CREDITS",
			meterSlug: "api-calls",
			units: 1000,
			available: 640,
			credits: [],
		},
		{
			benefitId: ben(4),
			slug: "reader-license",
			name: "Reader license",
			grants: [PAY_GRANT_STATE],
			type: "LICENSE_KEYS",
			licenseKeys: [
				{
					id: LICENSE_KEY_ID,
					grantId: PAY_GRANT_ID,
					displayKey: "READER-****-7F3A",
					status: "GRANTED",
					expiresAt: "2026-10-01T00:00:00.000Z",
				},
				{
					id: REVOKED_KEY_ID,
					grantId: PAY_GRANT_ID,
					displayKey: "READER-****-91C2",
					status: "REVOKED",
					expiresAt: null,
				},
			],
		},
		{
			benefitId: ben(5),
			slug: "handbook",
			name: "Handbook",
			grants: [PAY_GRANT_STATE],
			type: "FILE_DOWNLOADS",
			files: [{ id: FILE_ID, filename: "handbook.pdf", size: 2_048_000 }],
		},
		{
			benefitId: ben(6),
			slug: "discord-role",
			name: "Discord role",
			grants: [SUB_GRANT_STATE],
			type: "DISCORD",
			deliveries: [
				{ grantId: SUB_GRANT_ID, status: "DELIVERED", linked: true },
			],
		},
		{
			benefitId: ben(7),
			slug: "repo-access",
			name: "Repository access",
			grants: [SUB_GRANT_STATE],
			type: "GITHUB_REPOSITORY",
			deliveries: [{ grantId: SUB_GRANT_ID, status: "PENDING", linked: false }],
		},
		{
			benefitId: ben(8),
			slug: "slack-channel",
			name: "Slack channel",
			grants: [PAY_GRANT_STATE],
			type: "SLACK_CONNECT",
			deliveries: [{ grantId: PAY_GRANT_ID, status: "FAILED", linked: true }],
		},
	],
	limits: [],
};

const refuse: DomainWriteCallable = async () => {
	throw new Error("not under test here");
};

const apiError = (
	statusCode: number,
	errorCode: string,
	message: string,
): Error =>
	Object.assign(new Error(message), {
		name: "ENDPOINT_ERROR",
		cause: Object.assign(new Error(message), { statusCode, errorCode }),
	});

const stateApi = (state: DomainWriteCallable | undefined) => {
	const calls: Array<Parameters<DomainWriteCallable>[0]> = [];
	const customersApi: DomainWriteCallables["customers"] = {
		create: refuse,
		update: refuse,
		delete: refuse,
	};
	if (state !== undefined) {
		customersApi.state = async (context) => {
			calls.push(context);
			return state(context);
		};
	}
	const api: DomainWriteCallables = {
		customers: customersApi,
		webhookDeliveries: { replay: refuse },
		products: {
			create: refuse,
			update: refuse,
			delete: refuse,
			benefits: { attach: refuse, detach: refuse },
		},
		prices: {
			create: refuse,
			update: refuse,
			archive: refuse,
			tiers: { create: refuse },
		},
		discounts: { create: refuse, update: refuse, delete: refuse },
		invoices: {
			create: refuse,
			update: refuse,
			finalize: refuse,
			void: refuse,
			markUncollectible: refuse,
		},
		invoiceItems: {
			create: refuse,
			retrieve: refuse,
			update: refuse,
			delete: refuse,
		},
		subscriptions: {
			update: refuse,
			cancel: refuse,
			pause: refuse,
			resume: refuse,
		},
		checkout: { sessions: { create: refuse, expire: refuse } },
		meters: { create: refuse, update: refuse, usage: refuse },
		meterEvents: { create: refuse },
		paymentMethods: {
			create: refuse,
			update: refuse,
			attach: refuse,
			detach: refuse,
			delete: refuse,
		},
		benefits: { create: refuse, update: refuse, delete: refuse },
	};
	return { api, calls };
};

describe("customer state read", () => {
	it("maps every benefit type and both grant sources to the contract", async () => {
		const { api, calls } = stateApi(async () => STATE_ANSWER);
		expect(await customerState(api, CUSTOMER_ID)).toEqual(STATE);
		expect(calls).toEqual([{ params: { id: CUSTOMER_ID } }]);
	});

	it("answers an empty state with no benefits", async () => {
		const { api } = stateApi(async () => ({ ...STATE_ANSWER, benefits: [] }));
		expect(await customerState(api, CUSTOMER_ID)).toEqual({
			customerId: CUSTOMER_ID,
			version: 4,
			generatedAt: "2026-09-29T10:00:00.000Z",
			benefits: [],
			limits: [],
		});
	});

	it("refuses with customer_state_unavailable when the core has no state callable", async () => {
		const { api } = stateApi(undefined);
		const refused = await rejection(() => customerState(api, CUSTOMER_ID));
		expect(refused.code).toBe("customer_state_unavailable");
	});

	it("answers the core's 404 as unknown_customer with the api's sentence", async () => {
		const sentence = `No customer found with id: '${CUSTOMER_ID}'`;
		const { api } = stateApi(async () => {
			throw apiError(404, "CUSTOMER_NOT_FOUND", sentence);
		});
		const refused = await rejection(() => customerState(api, CUSTOMER_ID));
		expect(refused.code).toBe("unknown_customer");
		expect(refused.message).toBe(sentence);
	});

	it("answers a malformed answer with domain_unavailable", async () => {
		const [first] = STATE_ANSWER.benefits;
		const malformed: unknown[] = [
			null,
			{ ...STATE_ANSWER, object: "customer" },
			{ ...STATE_ANSWER, generated_at: "2026-09-29T10:00:00.000Z" },
			{ ...STATE_ANSWER, benefits: [{ ...first, type: "COUPON" }] },
			{
				...STATE_ANSWER,
				benefits: [
					{ ...first, grants: [{ ...PAY_GRANT, source: { kind: "gift" } }] },
				],
			},
		];
		for (const answer of malformed) {
			const { api } = stateApi(async () => answer);
			expect(
				(await rejection(() => customerState(api, CUSTOMER_ID))).code,
				JSON.stringify(answer),
			).toBe("domain_unavailable");
		}
	});

	it("refuses a malformed customer id before the core", async () => {
		const { api, calls } = stateApi(async () => STATE_ANSWER);
		expect((await rejection(() => customerState(api, "cus_nope"))).code).toBe(
			"unknown_customer",
		);
		expect(calls).toEqual([]);
	});

	it("answers each refusal over the lane's state route with its status", async () => {
		const request = async (state: DomainWriteCallable | undefined) => {
			const lane = createDomainLane({
				// SAFETY: getCustomerState delegates solely to api.customers.state and never reads DomainContext fields.
				ctxPromise: Promise.resolve({} as DomainContext),
				api: stateApi(state).api,
			});
			const url = new URL(
				`http://127.0.0.1${DOMAIN_LANE_BASE}/customers/${CUSTOMER_ID}/state`,
			);
			const match = matchDomainRoute(domainRoutes(lane), url, "GET");
			if (!match.ok) throw new Error("expected the state route to match");
			return match.route.handle(url);
		};

		expect(await request(async () => STATE_ANSWER)).toEqual({
			status: 200,
			body: STATE,
		});
		expect(
			await request(async () => {
				throw apiError(404, "CUSTOMER_NOT_FOUND", "No customer found");
			}),
		).toEqual({
			status: 404,
			body: { code: "unknown_customer", message: "No customer found" },
		});
		expect(await request(undefined)).toMatchObject({
			status: 404,
			body: { code: "customer_state_unavailable" },
		});
		expect(await request(async () => ({ object: "customer" }))).toMatchObject({
			status: 501,
			body: { code: "domain_unavailable" },
		});
	});
});

const stateSkip = integrationUnavailableReason() ?? redisUnavailableReason();

describe.skipIf(stateSkip !== null)(
	"customer state read (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let cache: TestRedis;
		let client: Redis;
		let senly: {
			$context: Promise<DomainContext>;
			$api: DomainWriteCallables;
			$queues: Promise<Record<string, { close(): Promise<void> }> | undefined>;
		};
		let ada = "";

		beforeAll(async () => {
			kit = await createTestDatabase();
			cache = await createTestRedis();
			process.env.SENLY_STUDIO = "1";
			process.env.NODE_ENV = "development";
			process.env.SENLY_SECRET = "studio-customer-state-test-secret-ab";
			client = new Redis({ host: cache.host, port: cache.port });

			// SAFETY: integration harness passes a real pg Pool and ioredis client into createSenly and narrows the returned handle to the fields read by this test.
			senly = createSenly({
				version: "2026-11-26",
				appName: "studio-customer-state-test",
				baseURL: "http://127.0.0.1:4983",
				database: kit.pool,
				// SAFETY: ioredis Redis satisfies the structural client interface expected by ioRedisAdapter across workspace type versions.
				redis: ioRedisAdapter({ client: client as never }),
			} as never) as never;

			await senly.$context;
			ada = (
				await kit.internalAdapter.createCustomer({
					email: "ada@example.com",
					first_name: "Ada",
					last_name: "Lovelace",
				})
			).id;
		}, 240_000);

		afterAll(async () => {
			const queues = await senly?.$queues;
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			client?.disconnect();
			await cache?.teardown();
			await kit?.teardown();
		});

		it("reads Ada's granted credits through the lane", async () => {
			const lane = createDomainLane({
				ctxPromise: senly.$context,
				api: senly.$api,
			});
			expect(await lane.getCustomerState(ada)).toMatchObject({
				customerId: ada,
				benefits: [],
			});

			await createMeter(senly.$api, {
				name: "API calls",
				slug: "api-calls",
				eventName: "api.call",
				aggregation: "COUNT",
			});
			// SAFETY: senly.$api.benefits.create returns the created benefit payload containing its string id.
			const benefit = (await senly.$api.benefits.create({
				body: {
					type: "CREDITS",
					name: "API credits",
					slug: "api-credits",
					properties: { meter_slug: "api-calls", units: 1000 },
				},
			})) as { id: string };
			// SAFETY: test harness createPaymentIntent supplies default values for optional columns omitted here.
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 10_000,
				currency: "KES",
				phone_number: "+254700000002",
				customer_id: ada,
				provider: "DARAJA",
			} as never);
			// SAFETY: senly.$context resolves to the full SenlyContext required by grantBenefitsForPurchase; local type narrows it to DomainContext.
			await grantBenefitsForPurchase((await senly.$context) as never, {
				customerId: ada,
				benefitIds: [benefit.id],
				paymentIntentId: intent.id,
			});

			const state = await lane.getCustomerState(ada);
			expect(state.customerId).toBe(ada);
			expect(Number.isNaN(Date.parse(state.generatedAt))).toBe(false);
			expect(state.benefits).toEqual([
				{
					benefitId: benefit.id,
					slug: "api-credits",
					name: "API credits",
					grants: [
						{
							id: expect.stringMatching(/^bgr_/),
							grantedAt: expect.any(String),
							source: { kind: "payment", paymentIntentId: intent.id },
						},
					],
					type: "CREDITS",
					meterSlug: "api-calls",
					units: 1000,
					available: 1000,
					credits: [
						{
							grantId: expect.stringMatching(/^bgr_/),
							remaining: 1000,
							expiresAt: null,
						},
					],
				},
			]);
		});

		it("answers an unknown customer as unknown_customer", async () => {
			const lane = createDomainLane({
				ctxPromise: senly.$context,
				api: senly.$api,
			});
			expect(
				(
					await rejection(() =>
						lane.getCustomerState("cus_00000000-0000-4000-8000-000000000000"),
					)
				).code,
			).toBe("unknown_customer");
		});
	},
);
