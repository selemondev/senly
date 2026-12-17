import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

const BASE_URL = "https://sandbox.safaricom.co.ke";
const STK_PATH = "/mpesa/stkpush/v1/processrequest";
const OAUTH_LATENCY_MS = 50;

type OauthReply = "token" | 401;

let issued = 0;
let validToken: string | null = null;
let oauthReply: OauthReply = "token";
let rejectEveryToken = false;
let oauthRequests = 0;
let stkAuthorizations: string[] = [];

const stubDaraja = () => {
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
			const request = new Request(input, init);
			if (request.url.includes("/oauth/v1/generate")) {
				oauthRequests += 1;
				const latency = Promise.withResolvers<void>();
				setTimeout(latency.resolve, OAUTH_LATENCY_MS);
				await latency.promise;
				if (oauthReply === 401) {
					return new Response("unauthorized", { status: 401 });
				}
				issued += 1;
				validToken = `tok-${issued}`;
				return Response.json({ access_token: validToken, expires_in: "3599" });
			}
			const authorization = request.headers.get("authorization") ?? "";
			stkAuthorizations.push(authorization);
			if (rejectEveryToken || authorization !== `Bearer ${validToken}`) {
				return Response.json(
					{ errorCode: "404.001.03", errorMessage: "Invalid Access Token" },
					{ status: 404 },
				);
			}
			return Response.json({
				ResponseCode: "0",
				MerchantRequestID: "mr_1",
				CheckoutRequestID: "ws_CO_1",
			});
		}),
	);
};

const skip = redisUnavailableReason();

describe.skipIf(skip !== null)(
	"Daraja access token shared through Redis",
	() => {
		let redis: TestRedis;
		let raw: Redis;
		let keyPrefix: string;

		const startProcess = async () => {
			vi.resetModules();
			const tokens = await import("@/core/providers/daraja/constant");
			const http = await import("@/core/utils/fetch");
			// SAFETY: ioredis implements every command in IORedisClient; its overloaded `set` signature differs structurally.
			tokens.shareDarajaTokenThrough(
				ioRedisAdapter({ client: raw as never, keyPrefix }),
			);
			http.initFetch({
				baseURL: BASE_URL,
				getToken: tokens.getToken,
				invalidateToken: tokens.invalidateToken,
			});
			return {
				getToken: tokens.getToken,
				pushStk: () => http.$fetch(STK_PATH, { method: "POST", body: "{}" }),
			};
		};

		beforeAll(async () => {
			redis = await createTestRedis();
			raw = new Redis({
				host: redis.host,
				port: redis.port,
				lazyConnect: true,
			});
			await raw.connect();
		}, 60_000);

		afterAll(async () => {
			raw?.disconnect();
			await redis?.teardown();
		});

		beforeEach(() => {
			keyPrefix = `daraja-token-${Math.random().toString(36).slice(2, 10)}:`;
			issued = 0;
			validToken = null;
			oauthReply = "token";
			rejectEveryToken = false;
			oauthRequests = 0;
			stkAuthorizations = [];
			vi.stubEnv("DARAJA_CONSUMER_KEY", "shared-key");
			vi.stubEnv("DARAJA_CONSUMER_SECRET", "shared-secret");
			vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "174379");
			vi.stubEnv("DARAJA_PASS_KEY", "pass-key");
			stubDaraja();
		});

		afterEach(() => {
			vi.unstubAllGlobals();
			vi.unstubAllEnvs();
		});

		it("issues one token for two processes asking at once", async () => {
			const first = await startProcess();
			const second = await startProcess();

			const tokens = await Promise.all([first.getToken(), second.getToken()]);

			expect(tokens).toEqual(["tok-1", "tok-1"]);
			expect(oauthRequests).toBe(1);
		});

		it("refreshes once after Daraja rejects the token, and the other process reuses the refresh", async () => {
			const first = await startProcess();
			const second = await startProcess();
			await Promise.all([first.getToken(), second.getToken()]);
			validToken = "issued-elsewhere";

			const firstPush = await first.pushStk();
			const secondPush = await second.pushStk();

			expect(firstPush.error).toBeNull();
			expect(secondPush.error).toBeNull();
			expect(oauthRequests).toBe(2);
			expect(stkAuthorizations).toEqual([
				"Bearer tok-1",
				"Bearer tok-2",
				"Bearer tok-1",
				"Bearer tok-2",
			]);
		});

		it("issues one new token when both processes see the rejection at once", async () => {
			const first = await startProcess();
			const second = await startProcess();
			await Promise.all([first.getToken(), second.getToken()]);
			validToken = "issued-elsewhere";

			const pushes = await Promise.all([first.pushStk(), second.pushStk()]);

			expect(pushes.map((push) => push.error)).toEqual([null, null]);
			expect(oauthRequests).toBe(2);
		});

		it("retries a rejected call only once", async () => {
			const first = await startProcess();
			rejectEveryToken = true;

			const push = await first.pushStk();

			expect(push.error).toMatchObject({ status: 404 });
			expect(stkAuthorizations).toEqual(["Bearer tok-1", "Bearer tok-2"]);
			expect(oauthRequests).toBe(2);
		});

		it("fails both processes on one rejected token request", async () => {
			const first = await startProcess();
			const second = await startProcess();
			oauthReply = 401;

			const outcomes = await Promise.allSettled([
				first.getToken(),
				second.getToken(),
			]);

			expect(outcomes).toMatchObject([
				{
					status: "rejected",
					reason: { errorCode: "[TOKEN_FETCH_FAILURE]" },
				},
				{
					status: "rejected",
					reason: { errorCode: "[TOKEN_FETCH_FAILURE]" },
				},
			]);
			expect(oauthRequests).toBe(1);
		});
	},
);
