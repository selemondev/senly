// senly.$api reaches :id routes in process; the flattened senly.customers.* surface forwards only body/query and cannot.
// Real Postgres and Redis, because only a committed write proves the call ran the router's handler.
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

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
const describeIntegration = unavailable ? describe.skip : describe;

describeIntegration("instance in-process api surface", () => {
	const savedStudio = process.env.SENLY_STUDIO;
	const savedNodeEnv = process.env.NODE_ENV;

	let database: TestDatabase;
	let redis: TestRedis;
	let client: Redis;
	let senly: Payment<SenlyOptions>;

	beforeAll(async () => {
		// The boot gate and environment validator read process.env live, so set it before createSenly.
		process.env.SENLY_STUDIO = "1";
		process.env.NODE_ENV = "development";

		database = await createTestDatabase();
		redis = await createTestRedis();
		client = new Redis({
			host: redis.host,
			port: redis.port,
			lazyConnect: true,
		});
		await client.connect();
		// init() installs a module-level Redis singleton, so reset it for a clean boot in any order.
		resetRedis();

		senly = createSenly<SenlyOptions>({
			appName: "instance-api-surface-test",
			baseURL: "http://127.0.0.1:0",
			secret: "instance-api-surface-secret",
			version: DEFAULT_VERSION,
			database: () => database.adapter,
			// SAFETY: ioredis' overloaded signatures don't fit the adapter's structural client type, but the client is compatible.
			redis: ioRedisAdapter({ client: client as never }),
		});

		// Fail here if the instance never boots, not inside a route call where it reads as a route bug.
		await senly.$context;
		// Two containers plus a full instance boot exceed vitest's 10s hook default.
	}, 120_000);

	afterAll(async () => {
		// Queues hold ioredis connections; close them so the suite exits even when an assertion fails.
		const queues = await senly?.$queues;
		await Promise.allSettled(
			Object.values(queues ?? {}).map((queue) => queue.close()),
		);
		resetRedis();
		client?.disconnect();
		await redis?.teardown();
		await database?.teardown();

		if (savedStudio === undefined) delete process.env.SENLY_STUDIO;
		else process.env.SENLY_STUDIO = savedStudio;
		if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
		else process.env.NODE_ENV = savedNodeEnv;
	}, 120_000);

	beforeEach(async () => {
		await database.reset();
	});

	// The wrapper forces asResponse false, so the 201 is not observable in process.
	const createThroughApi = async (email: string) => {
		const created = (await senly.$api.customers.create({
			body: { email, first_name: "Ada" },
		})) as { id: string; first_name: string; email: string };
		expect(created).toMatchObject({ email, first_name: "Ada" });
		expect(created.id).toMatch(/^cus_/);
		return created;
	};

	it("drives POST /customers and PUT /customers/:id in process", async () => {
		const created = await createThroughApi("studio-writes@example.com");

		const updated = (await senly.$api.customers.update({
			params: { id: created.id },
			body: { first_name: "Grace" },
		})) as { id: string; first_name: string };

		expect(updated).toMatchObject({ id: created.id, first_name: "Grace" });

		// Read back through the harness adapter to prove the update committed, not just echoed.
		expect(
			await database.internalAdapter.findCustomerById(created.id),
		).toMatchObject({ id: created.id, first_name: "Grace" });
	}, 30_000);

	it("exposes the routed path on each callable", async () => {
		expect(senly.$api.customers.create.path).toBe("/customers");
		expect(senly.$api.customers.update.path).toBe("/customers/:id");
		expect(senly.$api.customers.delete.path).toBe("/customers/:id");
	});

	it("cannot reach a :id route through the flattened top-level surface", async () => {
		const created = await createThroughApi("flattened@example.com");

		// wrapEndpoints forwards only body/query, so the closure has no route identity to fill ctx.params.
		expect(Object.hasOwn(senly.$api.customers.update, "path")).toBe(true);
		expect(Object.hasOwn(senly.customers.update, "path")).toBe(false);

		await expect(
			senly.customers.update({ first_name: "Hopper" }),
		).rejects.toThrow();

		expect(
			await database.internalAdapter.findCustomerById(created.id),
		).toMatchObject({ id: created.id, first_name: "Ada" });
	}, 30_000);
});
