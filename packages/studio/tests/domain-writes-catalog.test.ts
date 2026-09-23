/**
 * The catalog's product writes.
 *
 * The pure half pins the lane's own edges — what it refuses before the
 * callable, what it hands the callable, how it words the callable's verdicts.
 * The Docker half runs the app's real `$api` against PostgreSQL and Redis,
 * because what it asserts is the SDK behaviour studio's product surface is
 * built on: that a studio write is evented and audited like an api write,
 * that archiving cascades to the prices, and that delete is refused while a
 * price is live.
 */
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
import {
	createProduct,
	deleteProduct,
	setProductActive,
	updateProduct,
} from "../src/lanes/domain/write";
import type {
	DomainWriteCallable,
	DomainWriteCallables,
} from "../src/lanes/domain/write";

const PRODUCT_ID = "prod_0199a0a0-0000-7000-8000-000000000001";

/** A product as the callable answers it: snake_case, unix seconds. */
const sdkProduct = {
	id: PRODUCT_ID,
	object: "product",
	name: "Pro plan",
	description: null,
	type: "service",
	images: [],
	active: true,
	metadata: {},
	marketing_features: null,
	package_dimensions: null,
	shippable: false,
	url: null,
	default_price: null,
	deleted: false,
	deleted_at: null,
	created_at: 1_700_000_000,
	updated_at: null,
};

/** An `ApiError` as the SDK throws it, wrapped one link deep. */
const apiError = (statusCode: number, message: string): Error =>
	Object.assign(new Error(message), {
		name: "ENDPOINT_ERROR",
		cause: Object.assign(new Error(message), { statusCode }),
	});

const refuse: DomainWriteCallable = async () => {
	throw new Error("not under test here");
};

/** A callable tree whose product callables answer `answer` and record. */
const recorder = (answer: DomainWriteCallable) => {
	const calls: Array<{ op: string; context: unknown }> = [];
	const record =
		(op: string): DomainWriteCallable =>
		async (context) => {
			calls.push({ op, context });
			return answer(context);
		};
	const api: DomainWriteCallables = {
		customers: { create: refuse, update: refuse, delete: refuse },
		webhookDeliveries: { replay: refuse },
		products: {
			create: record("create"),
			update: record("update"),
			delete: record("delete"),
		},
	};
	return { api, calls };
};

/** The lane error a write rejected with; anything else fails the case. */
const rejection = async (
	pending: Promise<unknown>,
): Promise<StudioDomainError> => {
	const error = await pending.then(
		() => {
			throw new Error("expected the write to reject");
		},
		(cause: unknown) => cause,
	);
	if (!(error instanceof StudioDomainError)) {
		throw new Error(`expected a StudioDomainError, got ${String(error)}`);
	}
	return error;
};

describe("catalog product writes without an instance", () => {
	it("refuses a nameless product before the callable runs", async () => {
		const { api, calls } = recorder(async () => sdkProduct);

		const error = await rejection(createProduct(api, { name: "" }));

		expect(error.code).toBe("invalid_input");
		expect(error.message).toMatch(/^name: /);
		expect(calls).toEqual([]);
	});

	it("hands an update to the callable as params and body, unchanged", async () => {
		const { api, calls } = recorder(async () => sdkProduct);
		const patch = { name: "Pro plan", description: "Everything" };

		const updated = await updateProduct(api, PRODUCT_ID, patch);

		expect(calls).toEqual([
			{ op: "update", context: { params: { id: PRODUCT_ID }, body: patch } },
		]);
		expect(updated).toMatchObject({
			id: PRODUCT_ID,
			name: "Pro plan",
			active: true,
			defaultPrice: null,
			createdAt: new Date(1_700_000_000 * 1000).toISOString(),
		});
	});

	it("archives through the same update callable", async () => {
		const { api, calls } = recorder(async () => ({
			...sdkProduct,
			active: false,
		}));

		const archived = await setProductActive(api, PRODUCT_ID, false);

		expect(calls).toEqual([
			{
				op: "update",
				context: { params: { id: PRODUCT_ID }, body: { active: false } },
			},
		]);
		expect(archived.active).toBe(false);
	});

	it("names the product, not a customer, when the id resolves to nothing", async () => {
		const sentence = `No product found with id: '${PRODUCT_ID}'`;
		const { api } = recorder(async () => {
			throw apiError(404, sentence);
		});

		for (const pending of [
			updateProduct(api, PRODUCT_ID, { name: "Pro plan" }),
			setProductActive(api, PRODUCT_ID, true),
			deleteProduct(api, PRODUCT_ID),
		]) {
			const error = await rejection(pending);
			expect(error.code).toBe("unknown_product");
			expect(error.message).toBe(sentence);
		}
	});

	it("reports a 404 on create as the payload's fault, in the api's words", async () => {
		const sentence = "No meter found with id: 'mtr_x'";
		const { api } = recorder(async () => {
			throw apiError(404, sentence);
		});

		const error = await rejection(createProduct(api, { name: "Pro plan" }));

		expect(error.code).toBe("invalid_input");
		expect(error.message).toBe(sentence);
	});

	it("reports a missing meter on create as the payload's fault", async () => {
		// The production path: the adapter's meter check throws a plain Error,
		// no status, which the lane's not-found fallback catches.
		const { api } = recorder(async () => {
			throw new Error("Meter mtr_x not found");
		});

		const error = await rejection(createProduct(api, { name: "Pro plan" }));

		expect(error.code).toBe("invalid_input");
		expect(error.message).toBe("Meter mtr_x not found");
	});

	it("refuses to put an answer that is not a product on the wire", async () => {
		const { api } = recorder(async () => ({ object: "list", data: [] }));

		for (const pending of [
			createProduct(api, { name: "Pro plan" }),
			updateProduct(api, PRODUCT_ID, { name: "Pro plan" }),
			deleteProduct(api, PRODUCT_ID),
		]) {
			expect((await rejection(pending)).code).toBe("write_failed");
		}
	});
});

const writeSkip = integrationUnavailableReason() ?? redisUnavailableReason();

describe.skipIf(writeSkip !== null)(
	"catalog product writes (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let cache: TestRedis;
		let client: Redis;
		/**
		 * The app's own instance, booted as a user's would be: the cascade and
		 * the delete refusal asserted below are the SDK's, not the lane's.
		 */
		let senly: {
			$context: Promise<unknown>;
			$api: DomainWriteCallables & {
				prices: {
					create: DomainWriteCallable;
					archive: DomainWriteCallable;
				};
			};
			$queues: Promise<Record<string, { close(): Promise<void> }> | undefined>;
		};

		/** The columns hold the bare uuid, not the prefixed public id. */
		const rowId = (publicId: string) => publicId.replace(/^prod_/, "");

		beforeAll(async () => {
			kit = await createTestDatabase();
			cache = await createTestRedis();

			// The same two switches launchStudio sets before importing the
			// app module: studio mode skips schedulers and env validation.
			process.env.SENLY_STUDIO = "1";
			process.env.NODE_ENV = "development";
			client = new Redis({ host: cache.host, port: cache.port });

			// SAFETY: the instance's public type is `Payment`, which studio
			// never imports; the suite reaches the members it needs
			// structurally, as the lane and the connector do.
			senly = createSenly({
				appName: "studio-catalog-writes-test",
				baseURL: "http://127.0.0.1:4983",
				secret: "studio-catalog-writes-test-secret",
				database: kit.pool,
				// SAFETY: bridge ioredis' overloaded signatures onto the
				// adapter's structural client surface, as the core suites do.
				redis: ioRedisAdapter({ client: client as never }),
			} as never) as never;

			await senly.$context;
		}, 240_000);

		afterAll(async () => {
			// BullMQ queues hold ioredis connections; close them or the suite
			// hangs after the last assertion.
			const queues = await senly?.$queues;
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			client?.disconnect();
			await cache?.teardown();
			await kit?.teardown();
		});

		it("creates a product that is evented and audited like an api write", async () => {
			const created = await createProduct(senly.$api, { name: "Starter" });

			expect(created).toMatchObject({
				id: expect.stringMatching(/^prod_[0-9a-f-]{36}$/i),
				name: "Starter",
				active: true,
				defaultPrice: null,
			});

			const events = await kit.pool.query<{ type: string }>(
				`select "type" from "events" where "object_id" = $1`,
				[rowId(created.id)],
			);
			expect(events.rows.map((row) => row.type)).toEqual(["product.created"]);

			const audit = await kit.pool.query<{ action: string }>(
				`select "action" from "audit_logs" where "object_id" = $1`,
				[rowId(created.id)],
			);
			expect(audit.rows.map((row) => row.action)).toEqual(["CREATE"]);
		});

		it("archiving a product deactivates every price on it", async () => {
			const created = await createProduct(senly.$api, {
				name: "Growth",
				default_price_data: { unit_amount: 1_000, currency: "KES" },
			});
			await senly.$api.prices.create({
				body: { product_id: created.id, unit_amount: 2_000, currency: "KES" },
			});

			const before = await kit.pool.query<{ active: boolean }>(
				`select "active" from "prices" where "product_id" = $1`,
				[rowId(created.id)],
			);
			expect(before.rows.map((row) => row.active)).toEqual([true, true]);

			const archived = await setProductActive(senly.$api, created.id, false);
			expect(archived.active).toBe(false);

			const after = await kit.pool.query<{ active: boolean }>(
				`select "active" from "prices" where "product_id" = $1`,
				[rowId(created.id)],
			);
			expect(after.rows.map((row) => row.active)).toEqual([false, false]);
		});

		it("refuses to delete a product with a live price, then deletes it", async () => {
			const created = await createProduct(senly.$api, {
				name: "Scale",
				default_price_data: { unit_amount: 5_000, currency: "KES" },
			});
			const priceId = created.defaultPrice?.id;
			if (priceId === undefined) throw new Error("expected a default price");

			const refused = await rejection(deleteProduct(senly.$api, created.id));
			expect(refused.code).toBe("invalid_input");
			expect(refused.message).toBe(
				"Cannot delete a product with active prices. Deactivate all prices first.",
			);

			await senly.$api.prices.archive({ params: { id: priceId } });

			expect(await deleteProduct(senly.$api, created.id)).toEqual({
				id: created.id,
				deleted: true,
			});
		});
	},
);
