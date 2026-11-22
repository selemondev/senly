import { ApiError } from "@senly/errors";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { toCallError } from "@/core/api";
import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	requestAccountBalance,
	retrieveLatestAccountBalance,
} from "@/core/api/routes/payouts/index";
import { findIssuedRequest } from "@/core/providers/daraja/issued-requests";
import {
	findLastAccountBalance,
	recordLastAccountBalance,
} from "@/core/providers/daraja/last-account-balance";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters, RedisClient } from "@/core/types/redis";
import { initFetch } from "@/core/utils/fetch";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import {
	createInactivePaymentRegistry,
	inactiveRefusal,
} from "@/test-support/inactive-payment-registry";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as unknown as RateLimiters;

const memoryRedis = (): RedisClient => {
	const values = new Map<string, unknown>();
	return {
		async get<T>(key: string) {
			return (values.get(key) ?? null) as T | null;
		},
		async set<T>(key: string, value: T) {
			values.set(key, value);
		},
	} as unknown as RedisClient;
};

const expectApiError = async (operation: () => Promise<unknown>) => {
	try {
		await operation();
	} catch (error) {
		const cause = toCallError(error);
		expect(cause).toBeInstanceOf(ApiError);
		return cause as ApiError;
	}
	throw new Error("Expected ApiError");
};

const ACK = {
	OriginatorConversationID: "515-5258085-1",
	ConversationID: "AG_20220221_201035c8b2d9e2f2d4a9",
	ResponseCode: "0",
	ResponseDescription: "Accept the service request successfully.",
};

type AccountBalanceBody = {
	object: string;
	app: string;
	read_at: number | null;
	completed_at: number | null;
	accounts: Array<{ name: string; currency: string; available: number }>;
};

type AccountBalanceRequestBody = {
	object: string;
	app: string;
	originator_conversation_id: string;
	conversation_id: string;
	requested_at: number;
};

describe("account balance routes", () => {
	let redis: RedisClient;
	let context: PaymentContext;
	let sent: Array<{ url: string; body: Record<string, unknown> }>;

	beforeAll(() => {
		initFetch({
			baseURL: "https://sandbox.safaricom.co.ke",
			getToken: async () => "test-token",
			invalidateToken: async () => {},
		});
	});

	beforeEach(() => {
		redis = memoryRedis();
		sent = [];
		context = {
			options: { version: "2026-08-27", redis },
			version: "2026-08-27",
			appName: "test",
			baseURL: "https://merchant.example.com",
			tunnelURL: "",
			runtimeEvents: { emit: <T>(value: T) => value },
			paymentRegistry: createTestPaymentRegistry(),
			requestId: "account-balance-test",
			plugins: [],
			pluginEvents: {},
			logger: {
				debug: () => {},
				info: () => {},
				warn: () => {},
				error: () => {},
			},
		} as unknown as PaymentContext;
		stubDarajaCollectEnv();
		vi.stubEnv("SENLY_URL", "https://merchant.example.com");
		vi.stubEnv("DARAJA_INITIATOR_NAME", "senly-initiator");
		vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "primary-credential");
		vi.stubEnv("DARAJA_INITIATOR_PASSWORD", "");
		vi.stubEnv("DARAJA_B2C_CONSUMER_KEY", "");
		vi.stubEnv("DARAJA_B2C_INITIATOR_NAME", "");
		vi.stubEnv("DARAJA_B2C_SECURITY_CREDENTIAL", "");
		vi.stubEnv("DARAJA_B2C_INITIATOR_PASSWORD", "");
		vi.stubEnv("DARAJA_B2C_SHORT_CODE", "");
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
				const request = new Request(input, init);
				sent.push({
					url: request.url,
					body: JSON.parse(await request.text()) as Record<string, unknown>,
				});
				return new Response(JSON.stringify(ACK), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			}),
		);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
	});

	const request = async (
		body?: Record<string, unknown>,
	): Promise<AccountBalanceRequestBody> => {
		const response = (await (
			requestAccountBalance(rateLimiters) as DirectEndpoint
		)({
			body,
			context,
			request: new Request("https://merchant.example.com", { method: "POST" }),
			asResponse: true,
		})) as Response;
		return (await response.json()) as AccountBalanceRequestBody;
	};

	const latest = async (
		query: Record<string, unknown>,
	): Promise<AccountBalanceBody> => {
		const response = (await (
			retrieveLatestAccountBalance(rateLimiters) as DirectEndpoint
		)({
			query,
			context,
			request: new Request("https://merchant.example.com"),
			asResponse: true,
		})) as Response;
		return (await response.json()) as AccountBalanceBody;
	};

	test("issues an Account Balance query for the primary shortcode and returns the acknowledgement", async () => {
		const result = await request({ app: "primary" });

		expect(result).toMatchObject({
			object: "account_balance_request",
			app: "primary",
			originator_conversation_id: ACK.OriginatorConversationID,
			conversation_id: ACK.ConversationID,
		});
		expect(Math.abs(result.requested_at - Date.now() / 1000)).toBeLessThan(60);
		const query = sent.find((call) =>
			call.url.endsWith("/mpesa/accountbalance/v1/query"),
		);
		expect(query?.body).toMatchObject({
			Initiator: "senly-initiator",
			SecurityCredential: "primary-credential",
			CommandID: "AccountBalance",
			PartyA: "600000",
			IdentifierType: "4",
		});
	});

	test("defaults to the b2c app when the body is omitted", async () => {
		const result = await request(undefined);

		expect(result.app).toBe("b2c");
		expect(
			sent.filter((call) => call.url.includes("accountbalance")),
		).toHaveLength(1);
	});

	test("queries the b2c shortcode with the B2C initiator when one is configured", async () => {
		vi.stubEnv("DARAJA_B2C_INITIATOR_NAME", "b2c-initiator");
		vi.stubEnv("DARAJA_B2C_SECURITY_CREDENTIAL", "b2c-credential");
		vi.stubEnv("DARAJA_B2C_SHORT_CODE", "600111");

		const result = await request({ app: "b2c" });

		expect(result.app).toBe("b2c");
		const query = sent.find((call) => call.url.includes("accountbalance"));
		expect(query?.body).toMatchObject({
			Initiator: "b2c-initiator",
			SecurityCredential: "b2c-credential",
			PartyA: "600111",
		});
	});

	test("remembers the issued query so the Result can be matched to its app", async () => {
		await request({ app: "b2c" });

		expect(
			await findIssuedRequest(redis, ACK.OriginatorConversationID),
		).toEqual({
			kind: "account_balance",
			conversation_id: ACK.ConversationID,
			app: "b2c",
		});
	});

	test("answers the operator PAYMENT_METHOD_INACTIVE while M-PESA is inactive and sends nothing", async () => {
		const refusal = await inactiveRefusal(() =>
			(requestAccountBalance(rateLimiters) as DirectEndpoint)({
				body: { app: "primary" },
				context: {
					...context,
					paymentRegistry: createInactivePaymentRegistry(),
				},
				request: new Request("https://merchant.example.com", {
					method: "POST",
				}),
			}),
		);

		expect(refusal).toEqual({
			status: 400,
			code: "PAYMENT_METHOD_INACTIVE",
			audience: "operator",
		});
		expect(sent).toHaveLength(0);
	});

	test("refuses with ACCOUNT_BALANCE_INITIATOR_NOT_CONFIGURED when no initiator is set and sends nothing", async () => {
		vi.stubEnv("DARAJA_INITIATOR_NAME", "");

		const error = await expectApiError(() => request({ app: "primary" }));

		expect(error.errorCode).toBe("ACCOUNT_BALANCE_INITIATOR_NOT_CONFIGURED");
		expect(Number(error.statusCode)).toBe(409);
		expect(sent).toHaveLength(0);
	});

	test("refuses a b2c query when only the b2c initiator name is set without a credential", async () => {
		vi.stubEnv("DARAJA_B2C_INITIATOR_NAME", "b2c-initiator");

		const error = await expectApiError(() => request({ app: "b2c" }));

		expect(error.errorCode).toBe("ACCOUNT_BALANCE_INITIATOR_NOT_CONFIGURED");
		expect(sent).toHaveLength(0);
	});

	test("rejects an app other than primary and b2c", async () => {
		const error = await expectApiError(() => request({ app: "till" }));

		expect(error.errorCode).toBe("VALIDATION_ERROR");
		expect(Number(error.statusCode)).toBe(400);
		expect(sent).toHaveLength(0);
	});

	test("returns empty accounts and null timestamps when no balance was recorded", async () => {
		expect(await latest({ app: "b2c" })).toEqual({
			object: "account_balance",
			app: "b2c",
			read_at: null,
			completed_at: null,
			accounts: [],
		});
		expect((await latest({ app: "primary" })).accounts).toEqual([]);
	});

	test("returns the recorded accounts with unix-second timestamps", async () => {
		await recordLastAccountBalance(redis, "b2c", {
			completed_at: 1_700_000_000,
			accounts: [
				{ name: "Utility Account", currency: "KES", available: 22_803_700 },
				{ name: "Working Account", currency: "KES", available: 70_000_000 },
			],
		});

		const result = await latest({ app: "b2c" });

		expect(result).toMatchObject({
			object: "account_balance",
			app: "b2c",
			completed_at: 1_700_000_000,
			accounts: [
				{ name: "Utility Account", currency: "KES", available: 22_803_700 },
				{ name: "Working Account", currency: "KES", available: 70_000_000 },
			],
		});
		expect(Math.abs((result.read_at ?? 0) - Date.now() / 1000)).toBeLessThan(
			60,
		);
	});

	test("keeps the primary and b2c balances apart", async () => {
		await recordLastAccountBalance(redis, "primary", {
			accounts: [{ name: "Utility Account", currency: "KES", available: 100 }],
		});

		expect((await latest({ app: "b2c" })).accounts).toEqual([]);
		const primary = await latest({ app: "primary" });
		expect(primary.accounts).toEqual([
			{ name: "Utility Account", currency: "KES", available: 100 },
		]);
		expect(primary.completed_at).toBeNull();
		expect((await findLastAccountBalance(redis, "b2c")) === null).toBe(true);
	});

	test("answers for the b2c app when the query omits app", async () => {
		await recordLastAccountBalance(redis, "b2c", {
			accounts: [{ name: "Utility Account", currency: "KES", available: 500 }],
		});

		const result = await latest({});

		expect(result.app).toBe("b2c");
		expect(result.accounts).toHaveLength(1);
	});

	test("rejects a latest-balance query with an unknown app", async () => {
		const error = await expectApiError(() => latest({ app: "other" }));

		expect(error.errorCode).toBe("VALIDATION_ERROR");
	});
});
