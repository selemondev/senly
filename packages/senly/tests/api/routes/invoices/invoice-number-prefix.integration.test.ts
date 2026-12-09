import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createSenly } from "@/core/init";
import { resetRedis } from "@/core/redis";
import { tunnelEventsToken } from "@/core/security";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestDatabase } from "@/test-support/pg-harness";
import { createTestDatabase } from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";
import { testClockUnavailable } from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const BASE_URL = "http://localhost:3000";
const SECRET =
	"3d9b1f7a5c2e8d4b6a0f9e1c3b5d7a8f2e4c6b0d9a1f3e5c7b8d2a4f6e0c1b3a";
const ENV_OVERRIDES = {
	NODE_ENV: "development",
	SENLY_STUDIO: undefined,
	SENLY_SECRET: SECRET,
	DARAJA_CONSUMER_KEY: "test-consumer-key",
	DARAJA_CONSUMER_SECRET: "test-consumer-secret",
	DARAJA_BUSINESS_SHORT_CODE: "174379",
	DARAJA_PASS_KEY: "test-pass-key",
} satisfies Record<string, string | undefined>;

type Running = {
	senly: Payment<SenlyOptions>;
	finalizeNext: () => Promise<string | null>;
	stop: () => Promise<void>;
};

describe.skipIf(skip !== null)(
	"invoice number prefixes (real PostgreSQL + Redis)",
	() => {
		let database: TestDatabase;
		let redis: TestRedis;
		let client: Redis;
		let seq = 0;
		const savedEnv: Record<string, string | undefined> = {};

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
		}, 120_000);

		afterAll(async () => {
			resetRedis();
			client?.disconnect();
			await redis?.teardown();
			await database?.teardown();
			for (const [key, value] of Object.entries(savedEnv)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}, 120_000);

		const create = (numberPrefix: string | undefined) => {
			resetRedis();
			const options: SenlyOptions = {
				appName: "invoice-number-prefix",
				baseURL: BASE_URL,
				version: DEFAULT_VERSION,
				database: () => database.adapter,
				redis: ioRedisAdapter({ client }),
				testClocks: true,
			};
			if (numberPrefix !== undefined) {
				options.invoices = { numberPrefix };
			}
			return createSenly<SenlyOptions>(options);
		};

		const stopOf = (senly: Payment<SenlyOptions>) => async () => {
			await senly.close();
		};

		const start = async (numberPrefix: string): Promise<Running> => {
			const senly = create(numberPrefix);
			await senly.$context;

			// STRUCTURAL: body is serialized with JSON.stringify for any route payload.
			const request = async <T>(
				method: string,
				path: string,
				body: unknown,
			) => {
				const response = await senly.handler(
					new Request(`${BASE_URL}/api/billing${path}`, {
						method,
						headers: {
							"content-type": "application/json",
							"idempotency-key": crypto.randomUUID(),
							authorization: `Bearer ${tunnelEventsToken(SECRET)}`,
						},
						body: JSON.stringify(body),
					}),
				);
				// SAFETY: callers name the response shape of the route they call.
				return { status: response.status, json: (await response.json()) as T };
			};
			// STRUCTURAL: body is forwarded to request and serialized as JSON for any route payload.
			const created = async <T>(path: string, body: unknown): Promise<T> => {
				const result = await request<T>("POST", path, body);
				expect(
					[200, 201],
					`${path}: ${result.status} ${JSON.stringify(result.json)}`,
				).toContain(result.status);
				return result.json;
			};

			const finalizeNext = async () => {
				seq += 1;
				const customer = await created<{ id: string }>("/customers", {
					email: `prefix-${seq}-${crypto.randomUUID().slice(0, 8)}@example.com`,
					first_name: "Achieng",
					phone_number: `+2547120${String(seq).padStart(5, "0")}`,
				});
				const invoice = await created<{ id: string }>("/invoices", {
					customer_id: customer.id,
					currency: "KES",
					collection_method: "SEND_INVOICE",
					days_until_due: 7,
				});
				await created("/invoice_line_items", {
					invoice_id: invoice.id,
					description: "Field notebook",
					quantity: 1,
					unit_amount: 1_000,
					currency: "KES",
				});
				const finalized = await created<{ number: string | null }>(
					`/invoices/${invoice.id}/finalize`,
					{},
				);
				return finalized.number;
			};

			return { senly, finalizeNext, stop: stopOf(senly) };
		};

		test("a new prefix starts at its own 000001 and the old prefix resumes at its own next number", async () => {
			const inv = await start("INV-");
			const first = await inv.finalizeNext();
			const second = await inv.finalizeNext();
			await inv.stop();

			const acme = await start("ACME-");
			const acmeFirst = await acme.finalizeNext();
			const acmeSecond = await acme.finalizeNext();
			await acme.stop();

			const back = await start("INV-");
			const third = await back.finalizeNext();
			await back.stop();

			expect({
				inv: [first, second],
				acme: [acmeFirst, acmeSecond],
				back: third,
			}).toEqual({
				inv: ["INV-000001", "INV-000002"],
				acme: ["ACME-000001", "ACME-000002"],
				back: "INV-000003",
			});
		}, 180_000);

		test.each([
			["CN-", "CN-"],
			["acme-", "acme-"],
			["a 13-character prefix", "ABCDEFGHIJKLM"],
			["an empty prefix", ""],
		])(
			"%s stops startup with an error that names the prefix",
			async (_label, prefix) => {
				const senly = create(prefix);

				await expect(senly.$context).rejects.toThrow(
					`invoices.numberPrefix "${prefix}"`,
				);
				await stopOf(senly)().catch(() => {});
			},
			60_000,
		);
	},
);
