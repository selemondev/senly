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

import { customerListQuerySchema } from "../src/lanes/domain/contract";
import { readCustomers } from "../src/lanes/domain/read";
import type { DomainContext } from "../src/lanes/domain/read";

const skip = integrationUnavailableReason() ?? redisUnavailableReason();

const NAMES = [
	"100% Cotton",
	"1000 Cotton",
	"100 percent",
	"100x Cotton",
	"a_c Studio",
	"abc Studio",
];

describe.skipIf(skip !== null)(
	"studio customer search treats % and _ as plain text (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let cache: TestRedis;
		let client: Redis;
		let senly: {
			$context: Promise<DomainContext>;
			$queues: Promise<Record<string, { close(): Promise<void> }> | undefined>;
		};
		let ctx: DomainContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			cache = await createTestRedis();
			process.env.SENLY_STUDIO = "1";
			process.env.NODE_ENV = "development";
			process.env.SENLY_SECRET =
				"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a";
			client = new Redis({ host: cache.host, port: cache.port });
			// SAFETY: integration harness passes a real pg Pool and ioredis client into createSenly and narrows the returned handle to the fields read by this test.
			senly = createSenly({
				version: "2026-11-26",
				appName: "studio-customer-search-wildcards-test",
				baseURL: "http://127.0.0.1:4983",
				database: kit.pool,
				// SAFETY: ioredis Redis satisfies the structural client interface expected by ioRedisAdapter across workspace type versions.
				redis: ioRedisAdapter({ client: client as never }),
			} as never) as never;
			ctx = await senly.$context;
			for (const [index, name] of NAMES.entries()) {
				await kit.internalAdapter.createCustomer({
					email: `wildcard-${index}@example.com`,
					first_name: name,
				});
			}
		}, 180_000);

		afterAll(async () => {
			const queues = await senly?.$queues;
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			client?.disconnect();
			await cache?.teardown();
			await kit?.teardown();
		});

		const search = async (term: string) =>
			(
				await readCustomers(
					ctx,
					customerListQuerySchema.parse({ search: term }),
				)
			).data
				.map((row) => row.firstName)
				.sort();

		it("a search for 100% returns only the name that contains 100%", async () => {
			expect(await search("100%")).toEqual(["100% Cotton"]);
		});

		it("a search for a_c returns only the name that contains a_c", async () => {
			expect(await search("a_c")).toEqual(["a_c Studio"]);
		});

		it("a search for 100 still returns every name that contains 100", async () => {
			expect(await search("100")).toEqual([
				"100 percent",
				"100% Cotton",
				"1000 Cotton",
				"100x Cotton",
			]);
		});
	},
);
