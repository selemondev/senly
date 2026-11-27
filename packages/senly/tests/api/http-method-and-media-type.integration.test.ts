import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createSenly } from "@/core/init";
import { resetRedis } from "@/core/redis";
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
	"billing.handler media type and method answers (real PostgreSQL + Redis)",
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
				appName: "http-method-media",
				baseURL: BASE_URL,
				version: DEFAULT_VERSION,
				database: () => database.adapter,
				redis: ioRedisAdapter({ client }),
			});
			await senly.$context;
		}, 120_000);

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

		const call = (
			method: string,
			path: string,
			headers: Record<string, string>,
			body?: string,
		): Promise<Response> =>
			senly.handler(
				new Request(`${BASE_URL}/api/billing${path}`, {
					method,
					headers,
					...(body === undefined ? {} : { body }),
				}),
			);

		const portalPath = `/customer_portal/cpt_${crypto.randomUUID()}`;

		test("a POST with a text/plain body answers 415 UNSUPPORTED_MEDIA_TYPE in the error envelope", async () => {
			const response = await call(
				"POST",
				`${portalPath}/subscriptions/sub_1/cancel`,
				{
					"content-type": "text/plain",
					"idempotency-key": crypto.randomUUID(),
				},
				"{}",
			);

			expect(response.status).toBe(415);
			expect(await response.json()).toMatchObject({
				error: {
					type: "invalid_request_error",
					code: "UNSUPPORTED_MEDIA_TYPE",
				},
			});
		});

		test("a POST with a form-encoded body answers 415 and never reaches the route", async () => {
			const response = await call(
				"POST",
				`${portalPath}/subscriptions/sub_1/cancel`,
				{
					"content-type": "application/x-www-form-urlencoded",
					"idempotency-key": crypto.randomUUID(),
				},
				"a=1",
			);

			expect(response.status).toBe(415);
		});

		test("a DELETE on a GET-only public route answers 405 METHOD_NOT_ALLOWED with an Allow header", async () => {
			const response = await call("DELETE", portalPath, {});

			expect(response.status).toBe(405);
			expect(response.headers.get("allow")).toBe("GET");
			expect(await response.json()).toMatchObject({
				error: { code: "METHOD_NOT_ALLOWED" },
			});
		});

		test("a GET on a POST-only public route lists POST in Allow", async () => {
			const response = await call(
				"GET",
				`${portalPath}/subscriptions/sub_1/cancel`,
				{},
			);

			expect(response.status).toBe(405);
			expect(response.headers.get("allow")).toBe("POST");
		});

		test("a path no route owns still answers 404, not 405", async () => {
			const response = await call("DELETE", "/no_such_route/anything", {});

			expect(response.status).toBe(404);
		});
	},
);
