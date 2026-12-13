import { createSenly } from "@senly/core";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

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

import { StudioDomainError } from "../src/lanes/domain/errors";
import { readCustomerName } from "../src/lanes/domain/read";
import type { DomainContext } from "../src/lanes/domain/read";
import { createInvoice } from "../src/lanes/domain/write";
import type {
	CustomerNameOf,
	DomainWriteCallables,
} from "../src/lanes/domain/write";

const SECRET =
	"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a";

const skip = integrationUnavailableReason() ?? redisUnavailableReason();

describe.skipIf(skip !== null)(
	"studio draft invoice writes on a fresh instance (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let cache: TestRedis;
		let client: Redis;
		let senly: {
			$context: Promise<DomainContext>;
			$api: DomainWriteCallables;
			$queues: Promise<Record<string, { close(): Promise<void> }> | undefined>;
		};
		let nameOf: CustomerNameOf;
		let seq = 0;

		const customer = async () => {
			seq += 1;
			return (
				await kit.internalAdapter.createCustomer({
					email: `draft-number-${seq}@example.com`,
					first_name: "Ada",
					last_name: "Lovelace",
				})
			).id;
		};

		beforeAll(async () => {
			kit = await createTestDatabase();
			cache = await createTestRedis();
			process.env.SENLY_STUDIO = "1";
			process.env.NODE_ENV = "development";
			process.env.SENLY_SECRET = SECRET;
			client = new Redis({ host: cache.host, port: cache.port });

			// SAFETY: integration harness passes a real pg Pool and ioredis client into createSenly and narrows the returned handle to the fields read by this test.
			senly = createSenly({
				version: "2026-11-26",
				appName: "studio-draft-invoice-number-test",
				baseURL: "http://127.0.0.1:4983",
				database: kit.pool,
				// SAFETY: ioredis Redis satisfies the structural client interface expected by ioRedisAdapter across workspace type versions.
				redis: ioRedisAdapter({ client: client as never }),
			} as never) as never;

			const ctx = await senly.$context;
			nameOf = (customerId) => readCustomerName(ctx, customerId);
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

		it("answers a new draft invoice, which has no number yet, as the draft", async () => {
			const ada = await customer();

			const created = await createInvoice(
				senly.$api,
				{ customer_id: ada, currency: "KES" },
				nameOf,
			);

			expect(created).toMatchObject({
				id: expect.stringMatching(/^in_[0-9a-f-]{36}$/i),
				status: "DRAFT",
				customerName: "Ada Lovelace",
			});
		});

		it("leaves no committed draft behind when it reports the create as failed", async () => {
			const ada = await customer();

			let outcome: Awaited<ReturnType<typeof createInvoice>> | Error;
			try {
				outcome = await createInvoice(
					senly.$api,
					{ customer_id: ada, currency: "KES" },
					nameOf,
				);
			} catch (error) {
				outcome = error instanceof Error ? error : new Error(String(error));
			}

			const { rows } = await kit.pool.query<{ n: number }>(
				`select count(*)::int as n from invoices where customer_id = $1 and status = 'DRAFT'`,
				[ada.replace(/^cus_/, "")],
			);
			expect(rows[0]?.n, String(outcome)).toBe(
				outcome instanceof StudioDomainError ? 0 : 1,
			);
		});
	},
);
