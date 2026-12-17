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
import { createRuntimeEvents } from "@/core/runtime/events";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters, RedisClient } from "@/core/types/redis";
import { initFetch } from "@/core/utils/fetch";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import {
	createInactivePaymentRegistry,
	inactiveRefusal,
} from "@/test-support/inactive-payment-registry";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

const memoryRedis = (): RedisClient => {
	const values = new Map<string, unknown>();
	return partialFake<RedisClient>({
		async get<T>(key: string) {
			// SAFETY: values stored by `set<T>` are read back under the caller's type `T`.
			return (values.get(key) ?? null) as T | null;
		},
		async set<T>(key: string, value: T) {
			values.set(key, value);
		},
	});
};

const expectApiError = async <T>(operation: () => Promise<T>) => {
	try {
		await operation();
	} catch (error) {
		const cause = toCallError(error);
		expect(cause).toBeInstanceOf(ApiError);
		if (!(cause instanceof ApiError)) throw new Error("Expected ApiError");
		return cause;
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

type JsonValue =
	| string
	| number
	| boolean
	| null
	| readonly JsonValue[]
	| { readonly [key: string]: JsonValue };
type JsonObject = Record<string, JsonValue>;

describe("account balance routes", () => {
	let redis: RedisClient;
	let context: PaymentContext;
	let sent: Array<{ url: string; body: JsonObject }>;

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
		context = partialFake<PaymentContext & { requestId: string }>({
			options: { version: "2026-11-26", redis },
			version: "2026-11-26",
			appName: "test",
			baseURL: "https://merchant.example.com",
			tunnelURL: "",
			runtimeEvents: createRuntimeEvents(),
			paymentRegistry: createTestPaymentRegistry(),
			requestId: "account-balance-test",
			plugins: [],
			pluginEvents: {},
			logger: {
				info: () => {},
				warn: () => {},
				logWarning: () => {},
				error: () => {},
			},
		});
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
				// SAFETY: Daraja client always posts a JSON object payload.
				const body = JSON.parse(await request.text()) as JsonObject;
				sent.push({
					url: request.url,
					body,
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

	const request = async (body?: {
		app?: string;
	}): Promise<AccountBalanceRequestBody> => {
		// SAFETY: requestAccountBalance returns a callable endpoint matching DirectEndpoint.
		const requestRoute = requestAccountBalance(rateLimiters) as DirectEndpoint;
		// SAFETY: asResponse: true makes the direct endpoint return a Web Response.
		const response = (await requestRoute({
			body,
			context,
			request: new Request("https://merchant.example.com", { method: "POST" }),
			asResponse: true,
		})) as Response;
		// SAFETY: requestAccountBalance responds with an AccountBalanceRequestBody JSON payload.
		return (await response.json()) as AccountBalanceRequestBody;
	};

	const latest = async (query: {
		app?: string;
	}): Promise<AccountBalanceBody> => {
		// SAFETY: retrieveLatestAccountBalance returns a callable endpoint matching DirectEndpoint.
		const latestRoute = retrieveLatestAccountBalance(
			rateLimiters,
		) as DirectEndpoint;
		// SAFETY: asResponse: true makes the direct endpoint return a Web Response.
		const response = (await latestRoute({
			query,
			context,
			request: new Request("https://merchant.example.com"),
			asResponse: true,
		})) as Response;
		// SAFETY: retrieveLatestAccountBalance responds with an AccountBalanceBody JSON payload.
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
		// SAFETY: requestAccountBalance returns a callable endpoint matching DirectEndpoint.
		const requestRoute = requestAccountBalance(rateLimiters) as DirectEndpoint;
		const refusal = await inactiveRefusal(() =>
			requestRoute({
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

	test("refuses with PAYMENT_CAPABILITY_UNSUPPORTED when no initiator is set and sends nothing", async () => {
		vi.stubEnv("DARAJA_INITIATOR_NAME", "");

		const error = await expectApiError(() => request({ app: "primary" }));

		expect(error.errorCode).toBe("PAYMENT_CAPABILITY_UNSUPPORTED");
		expect(Number(error.statusCode)).toBe(409);
		expect(sent).toHaveLength(0);
	});

	test("refuses a b2c query when only the b2c initiator name is set without a credential", async () => {
		vi.stubEnv("DARAJA_B2C_INITIATOR_NAME", "b2c-initiator");

		const error = await expectApiError(() => request({ app: "b2c" }));

		expect(error.errorCode).toBe("PAYMENT_CAPABILITY_UNSUPPORTED");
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
