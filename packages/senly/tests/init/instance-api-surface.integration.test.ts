/**
 * The in-process callable surface Studio's domain lane drives.
 *
 * Two claims, both about `:id` routes:
 *  - `senly.$api` carries the params-aware callables, so `PUT /customers/:id`
 *    is reachable in process and its write lands in Postgres.
 *  - the flattened top-level surface (`senly.customers.*`, built by
 *    `wrapEndpoints`) does not, and cannot be made to — it forwards only
 *    `body`/`query`, which is the whole reason `$api` exists.
 *
 * Real Postgres and real Redis: the point is that the write commits through
 * the same handler the HTTP router serves, and a fake adapter cannot show that.
 */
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
		// The worker/scheduler boot gate and the environment validator both read
		// process.env live, so the sentinel must be set before createSenly runs.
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
		// init() installs a module-level Redis singleton; reset it so this suite
		// owns a clean boot regardless of execution order.
		resetRedis();

		senly = createSenly<SenlyOptions>({
			appName: "instance-api-surface-test",
			baseURL: "http://127.0.0.1:0",
			secret: "instance-api-surface-secret",
			version: DEFAULT_VERSION,
			// `database` accepts a DBAdapterInstance factory
			// (src/types/db/adapter/index.ts:118); the harness hands back an
			// adapter already bound to the disposable database.
			database: () => database.adapter,
			// SAFETY: bridge ioredis' overloaded method signatures onto the
			// adapter's structural client surface — init-studio-mode.test.ts and
			// the rate-limit suite do the same; the client is fully compatible.
			redis: ioRedisAdapter({ client: client as never }),
		});

		// Fail loudly here if the instance never boots, rather than inside a
		// route call where the failure reads as a route bug.
		await senly.$context;
		// Two throwaway containers plus a full instance boot; vitest's 10s
		// default hook timeout is not enough (agents/index.test.ts:144 does the
		// same for its single container).
	}, 120_000);

	afterAll(async () => {
		// BullMQ Queue instances hold ioredis connections; close them so the
		// suite exits cleanly even when an assertion fails.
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

	// No `asResponse`: the wrapper forces better-call's own `asResponse` to
	// false (payment-endpoints.ts:133), so `ctx.json(result, { status: 201 })`
	// resolves to the bare payload and the 201 is not observable in process.
	// The payload is the route's validated CustomerResponse.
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

		// The update committed, not just echoed: read it back through the
		// harness's own adapter, outside the instance.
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

		// `wrapEndpoints` replaces each endpoint with a bare closure that
		// forwards only `body`/`query` (src/init/base.ts:67-73), so the
		// top-level callable is a different function that carries no route
		// identity and can never populate `ctx.params`.
		expect(Object.hasOwn(senly.$api.customers.update, "path")).toBe(true);
		expect(Object.hasOwn(senly.customers.update, "path")).toBe(false);

		await expect(
			senly.customers.update({ first_name: "Hopper" }),
		).rejects.toThrow();

		// And nothing was written — the flattened surface is not a slower path
		// to the same result, it is no path at all.
		expect(
			await database.internalAdapter.findCustomerById(created.id),
		).toMatchObject({ id: created.id, first_name: "Ada" });
	}, 30_000);
});
