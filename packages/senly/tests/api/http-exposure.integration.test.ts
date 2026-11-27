import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";

import { createSenly } from "@/core/init";
import { resetRedis } from "@/core/redis";
import { playgroundToken, tunnelEventsToken } from "@/core/security";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";
import { DEFAULT_VERSION } from "@/core/utils/version";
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

const unavailable = integrationUnavailableReason() ?? redisUnavailableReason();
const BASE_URL = "http://localhost:3000";
const SECRET =
	"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a";
const DEV_BEARER = `Bearer ${tunnelEventsToken(SECRET)}`;

const ENV_OVERRIDES: Record<string, string | undefined> = {
	NODE_ENV: "test",
	SENLY_STUDIO: undefined,
	SENLY_WEBHOOK_SECRET: SECRET,
	DARAJA_CONSUMER_KEY: "test-consumer-key",
	DARAJA_CONSUMER_SECRET: "test-consumer-secret",
	DARAJA_BUSINESS_SHORT_CODE: "174379",
	DARAJA_PASS_KEY: "test-pass-key",
};

describe.skipIf(unavailable !== null)(
	"billing.handler over HTTP (real PostgreSQL + Redis)",
	() => {
		const savedEnv: Record<string, string | undefined> = {};
		let database: TestDatabase;
		let redis: TestRedis;
		let client: Redis;
		let senly: Payment<SenlyOptions>;

		beforeAll(async () => {
			for (const [key, value] of Object.entries(ENV_OVERRIDES)) {
				savedEnv[key] = process.env[key];
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
			database = await createTestDatabase();
			redis = await createTestRedis();
			client = new Redis({
				host: redis.host,
				port: redis.port,
				lazyConnect: true,
				maxRetriesPerRequest: null,
			});
			await client.connect();
			resetRedis();
			senly = createSenly<SenlyOptions>({
				appName: "http-exposure",
				baseURL: BASE_URL,
				version: DEFAULT_VERSION,
				database: () => database.adapter,
				redis: ioRedisAdapter({ client }),
			});
			await senly.$context;
		}, 120_000);

		afterEach(() => {
			process.env.NODE_ENV = "test";
		});

		afterAll(async () => {
			const queues = await senly?.$queues;
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			resetRedis();
			client?.disconnect();
			await redis?.teardown();
			await database?.teardown();
			for (const [key, value] of Object.entries(savedEnv)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}, 120_000);

		const send = (
			method: string,
			path: string,
			authorization?: string,
		): Promise<Response> =>
			senly.handler(
				new Request(`${BASE_URL}/api/billing${path}`, {
					method,
					headers: {
						"content-type": "application/json",
						"idempotency-key": crypto.randomUUID(),
						...(authorization === undefined ? {} : { authorization }),
					},
					...(method === "GET" ? {} : { body: "{}" }),
				}),
			);

		const expectHidden = async (response: Response) => {
			expect(response.status).toBe(404);
			expect(await response.text()).toBe("");
		};

		test("answers a server-only route with an empty 404, never 405", async () => {
			await expectHidden(await send("POST", "/refunds"));
			await expectHidden(await send("GET", "/customers"));
			await expectHidden(await send("DELETE", "/customers"));
		});

		test("keeps server-only routes callable in-process", async () => {
			const customer = await senly.customers.create({
				email: "in-process@example.com",
				first_name: "Wanjiku",
				phone_number: "+254711000111",
			});

			expect(customer.email).toBe("in-process@example.com");
		});

		test("still routes a public token route", async () => {
			const response = await send("GET", `/pay/pay_${crypto.randomUUID()}`);

			expect(response.status).toBe(404);
			expect(await response.json()).toMatchObject({
				error: { type: "invalid_request_error" },
			});
		});

		test("serves server-only routes in development to the instance's dev token only", async () => {
			process.env.NODE_ENV = "development";
			expect((await send("GET", "/customers", DEV_BEARER)).status).toBe(200);
			await expectHidden(await send("GET", "/customers", `Bearer ${SECRET}`));
			await expectHidden(await send("GET", "/customers", "Bearer wrong"));
			await expectHidden(await send("GET", "/customers"));

			for (const nodeEnv of ["production", "test"]) {
				process.env.NODE_ENV = nodeEnv;
				await expectHidden(await send("GET", "/customers", DEV_BEARER));
			}
		});

		test("serves server-only routes in development to a fresh playground token only", async () => {
			process.env.NODE_ENV = "development";
			const fresh = playgroundToken(SECRET, new Date());
			const expired = playgroundToken(
				SECRET,
				new Date(Date.now() - 11 * 60 * 1000),
			);
			const foreign = playgroundToken("another-secret", new Date());

			expect(
				(await send("GET", "/customers", `Bearer ${fresh.token}`)).status,
			).toBe(200);
			await expectHidden(
				await send("GET", "/customers", `Bearer ${expired.token}`),
			);
			await expectHidden(
				await send("GET", "/customers", `Bearer ${foreign.token}`),
			);

			for (const nodeEnv of ["production", "test"]) {
				process.env.NODE_ENV = nodeEnv;
				await expectHidden(
					await send("GET", "/customers", `Bearer ${fresh.token}`),
				);
			}
		});
	},
);
