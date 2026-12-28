import { setDefaultTimeout } from "bun:test";

import { definePaymentProvider } from "@senly/provider";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { createSenly } from "@/core/init";
import { replayCallbackIntake } from "@/core/queue/workers/callback-intake";
import { closeRunningSenly } from "@/core/runtime/instance";
import type { SenlyOptions } from "@/core/types/init";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	MIGRATED_ENGINES,
	type MigratedDatabase,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";
import { createTestRedis, type TestRedis } from "@/test-support/redis-harness";

const SECRET =
	"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a";
const baseURL = "https://merchant.example.com";
const provider = definePaymentProvider({
	id: "shop",
	name: "Merchant",
	version: 1,
	config: {},
	methods: {
		card: { type: "card", name: "Card", flow: "HOSTED", currencies: ["USD"] },
	},
	callbacks: {
		hook: { method: "POST", kind: "event", path: "/event" },
		check: { method: "POST", kind: "validation", path: "/check" },
	},
	create() {
		return {
			account: "account-one",
			collect: {
				async send() {
					throw new Error("Unexpected charge");
				},
				async query() {
					return { status: "pending" };
				},
			},
			callbacks: {
				hook: {
					verify: async ({ headers }) => headers.get("x-verified") === "yes",
					handle: async ({ body }) => ({
						eventId: "evt_1",
						evidence: new TextDecoder().decode(body),
						facts: [
							{ kind: "attempt_hint" as const, providerReference: "ref_1" },
						],
						response: new Response("received", { status: 202 }),
					}),
				},
				check: {
					verify: async () => true,
					handle: async () => new Response("verified"),
				},
			},
		};
	},
});

const DATABASE_CALLS = new Set([
	"query",
	"connect",
	"execute",
	"getConnection",
]);

const countingPool = <T extends object>(pool: T, calls: string[]): T =>
	new Proxy(pool, {
		get(object, key) {
			// SAFETY: a Proxy get trap may read any key on its target; missing keys yield undefined.
			const value = object[key as keyof T];
			if (!(value instanceof Function)) return value;
			return (...args: unknown[]) => {
				if (DATABASE_CALLS.has(String(key))) calls.push(String(key));
				return value.apply(object, args);
			};
		},
	});

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"payment intake on %s",
	(engine) => {
		setDefaultTimeout(90_000);
		let db: MigratedDatabase;
		let redis: TestRedis;
		let client: Redis;
		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout([]));
			redis = await createTestRedis();
			client = new Redis({
				host: redis.host,
				port: redis.port,
				lazyConnect: true,
			});
			await client.connect();
		}, 300_000);
		afterEach(async () => {
			await closeRunningSenly();
			vi.unstubAllEnvs();
		});
		afterAll(async () => {
			client?.disconnect();
			await Promise.allSettled([db?.teardown(), redis?.teardown()]);
		}, 60_000);
		const boot = (database: SenlyOptions["database"]) =>
			createSenly<SenlyOptions>({
				version: DEFAULT_VERSION,
				appName: "intake",
				baseURL,
				basePath: "/billing",
				database,
				redis: ioRedisAdapter({ client }),
				trustSocketAddress: true,
				providers: { shop: provider() },
				mode: "live",
				telemetry: { enabled: false },
			});
		test("acknowledges only durable verified events without database calls and replays once on the next build", async () => {
			vi.stubEnv("NODE_ENV", "test");
			vi.stubEnv("SENLY_SECRET", SECRET);
			vi.stubEnv("SENLY_INTAKE", "1");
			vi.stubEnv("SENLY_STUDIO", undefined);
			const calls: string[] = [];
			const intake = boot(countingPool(db.pool, calls));
			const ctx = await intake.$context;
			const queue = ctx.internalQueues!.callbackIntake;
			expect(ctx.serving?.status).toBe("intake");
			expect(await queue.getWorkersCount()).toBe(0);
			const post = (route: string, verified = "yes") =>
				intake.handler(
					new Request(baseURL + "/billing/providers/shop/" + route, {
						method: "POST",
						headers: { "x-verified": verified },
						body: "migration-evidence",
					}),
				);
			expect((await post("check")).status).toBe(503);
			expect((await post("event", "no")).status).toBe(403);
			const failed = vi
				.spyOn(queue, "add")
				.mockRejectedValueOnce(new Error("Queue unavailable"));
			try {
				expect((await post("event")).status).toBe(503);
			} finally {
				failed.mockRestore();
			}
			const response = await post("event");
			expect(response.status).toBe(202);
			expect(await response.text()).toBe("received");
			expect(calls).toEqual([]);
			const jobs = await queue.getJobs(["waiting"]);
			expect(jobs).toHaveLength(1);
			const job = jobs[0]!;
			expect(job.data.kind).toBe("provider_event");
			expect(JSON.stringify(job.data)).not.toContain("migration-evidence");
			await intake.close();
			vi.stubEnv("SENLY_INTAKE", undefined);
			vi.stubEnv("SENLY_STUDIO", "1");
			const live = boot(() => db.adapter);
			const replay = replayCallbackIntake(await live.$context);
			await replay(job);
			await replay(job);
			expect(
				await db.select("provider_event_records", { provider: "shop" }),
			).toHaveLength(1);
		});
	},
);
