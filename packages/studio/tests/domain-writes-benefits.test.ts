// The Docker half runs the real `$api` because the refusals under test (slug conflict, held grants, attachments) are the SDK's.
import { createSenly } from "@senly/core";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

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

import type { BenefitDetail } from "../src/lanes/domain/contract";
import {
	BENEFIT_REFUSALS,
	StudioDomainError,
} from "../src/lanes/domain/errors";
import { readBenefitDetail } from "../src/lanes/domain/read";
import type { DomainContext } from "../src/lanes/domain/read";
import {
	attachBenefitProduct,
	createBenefit,
	createProduct,
	deleteBenefit,
	detachBenefitProduct,
	updateBenefit,
} from "../src/lanes/domain/write";
import type {
	BenefitDetailOf,
	DomainWriteCallable,
	DomainWriteCallables,
} from "../src/lanes/domain/write";

const BEN_ID = "ben_0199a0a0-0000-7000-8000-000000000050";
const PROD_ID = "prod_0199a0a0-0000-7000-8000-000000000051";

const refusal = (sdkCode: string): string => {
	const sentence = BENEFIT_REFUSALS[sdkCode];
	if (sentence === undefined) throw new Error(`no sentence for ${sdkCode}`);
	return sentence;
};
const SLUG_TAKEN = refusal("BENEFIT_SLUG_CONFLICT");
const HELD = refusal("BENEFIT_HAS_ACTIVE_GRANTS");
const BAD_PROPERTIES = refusal("BENEFIT_INVALID_PROPERTIES");
const TYPE_FIXED = refusal("BENEFIT_TYPE_IMMUTABLE");
const SLUG_FIXED = refusal("BENEFIT_SLUG_IMMUTABLE");
const ALREADY_ATTACHED = refusal("BENEFIT_ALREADY_ATTACHED");
const NOT_ATTACHED = refusal("BENEFIT_NOT_ATTACHED");
const NO_PRODUCT = refusal("PRODUCT_NOT_FOUND");

const detail: BenefitDetail = {
	benefit: {
		id: BEN_ID,
		name: "API credits",
		slug: "api-credits",
		type: "CREDITS",
		state: "active",
		description: null,
		productCount: 1,
		grantedCount: 0,
		createdAt: "2026-09-14T12:00:00.000Z",
		properties: { meter_slug: "api-calls", units: 1000 },
		metadata: null,
		updatedAt: "2026-09-14T12:00:00.000Z",
		deletedAt: null,
	},
	products: [{ id: PROD_ID, name: "Reader", active: true }],
	grantCounts: { PENDING: 0, GRANTED: 0, FAILED: 0, REVOKED: 0 },
	grants: [],
	files: [],
	events: [],
};

const creditsInput = {
	type: "CREDITS",
	name: "API credits",
	slug: "api-credits",
	properties: { meter_slug: "api-calls", units: 1000 },
};

/** An `ApiError` as the SDK throws it, wrapped one link deep. */
const apiError = (
	statusCode: number,
	errorCode: string,
	message: string,
): Error =>
	Object.assign(new Error(message), {
		name: "ENDPOINT_ERROR",
		cause: Object.assign(new Error(message), { statusCode, errorCode }),
	});

const rejection = async (
	pending: Promise<unknown>,
): Promise<StudioDomainError> => {
	try {
		await pending;
	} catch (error) {
		if (error instanceof StudioDomainError) return error;
		throw error;
	}
	throw new Error("expected the write to reject, but it resolved");
};

const refuse: DomainWriteCallable = async () => {
	throw new Error("not under test here");
};

type Step =
	| "benefits.create"
	| "benefits.update"
	| "benefits.delete"
	| "products.benefits.attach"
	| "products.benefits.detach"
	| "detail";

/** Every benefit callable answers with `answer`; `detailOf` answers `read`. */
const benefitApi = (
	answer: DomainWriteCallable,
	read: BenefitDetailOf = async () => detail,
) => {
	const calls: Array<{
		op: Step;
		context?: Parameters<DomainWriteCallable>[0];
	}> = [];
	const record =
		(op: Exclude<Step, "detail">): DomainWriteCallable =>
		async (context) => {
			calls.push({ op, context });
			return answer(context);
		};
	const api: DomainWriteCallables = {
		customers: { create: refuse, update: refuse, delete: refuse },
		webhookDeliveries: { replay: refuse },
		products: {
			create: refuse,
			update: refuse,
			delete: refuse,
			benefits: {
				attach: record("products.benefits.attach"),
				detach: record("products.benefits.detach"),
			},
		},
		prices: {
			create: refuse,
			update: refuse,
			archive: refuse,
			tiers: { create: refuse },
		},
		discounts: { create: refuse, update: refuse, delete: refuse },
		invoices: {
			create: refuse,
			update: refuse,
			finalize: refuse,
			void: refuse,
			markUncollectible: refuse,
		},
		invoiceItems: {
			create: refuse,
			retrieve: refuse,
			update: refuse,
			delete: refuse,
		},
		subscriptions: {
			update: refuse,
			cancel: refuse,
			pause: refuse,
			resume: refuse,
		},
		checkout: { sessions: { create: refuse, expire: refuse } },
		meters: { create: refuse, update: refuse, usage: refuse },
		meterEvents: { create: refuse },
		paymentMethods: {
			create: refuse,
			update: refuse,
			attach: refuse,
			detach: refuse,
			delete: refuse,
		},
		benefits: {
			create: record("benefits.create"),
			update: record("benefits.update"),
			delete: record("benefits.delete"),
		},
	};
	const detailOf: BenefitDetailOf = async (benefitId) => {
		calls.push({ op: "detail", context: { params: { id: benefitId } } });
		return read(benefitId);
	};
	return { api, detailOf, calls };
};

const unreadable: BenefitDetailOf = async () => {
	throw new Error("the detail read failed");
};

const sdkBenefit = {
	id: BEN_ID,
	object: "benefit",
	type: "CREDITS",
	name: "API credits",
	slug: "api-credits",
	description: null,
	properties: { meter_slug: "api-calls", units: 1000 },
	active: false,
	metadata: { team: "growth" },
	created_at: 1_789_000_000,
	updated_at: 1_789_000_060,
};

describe("benefit writes without an instance", () => {
	it("creates through the callable, then answers the created benefit's detail", async () => {
		const { api, detailOf, calls } = benefitApi(async () => sdkBenefit);

		expect(await createBenefit(api, creditsInput, detailOf)).toEqual(detail);
		expect(calls.map((call) => [call.op, call.context])).toEqual([
			["benefits.create", { body: creditsInput }],
			["detail", { params: { id: BEN_ID } }],
		]);
	});

	it("sends the benefit id as a path parameter and the product id where each route reads it", async () => {
		const { api, detailOf, calls } = benefitApi(async (context) =>
			context.params?.benefitId === undefined
				? { ...sdkBenefit, deleted: true }
				: { id: PROD_ID, benefit_id: BEN_ID, detached: true },
		);

		await updateBenefit(api, BEN_ID, { active: false }, detailOf);
		await attachBenefitProduct(api, BEN_ID, { productId: PROD_ID }, detailOf);
		await detachBenefitProduct(api, BEN_ID, PROD_ID, detailOf);
		expect(await deleteBenefit(api, BEN_ID)).toEqual({
			id: BEN_ID,
			deleted: true,
		});

		expect(
			calls
				.filter((call) => call.op !== "detail")
				.map((call) => [call.op, call.context]),
		).toEqual([
			["benefits.update", { params: { id: BEN_ID }, body: { active: false } }],
			[
				"products.benefits.attach",
				{ params: { id: PROD_ID }, body: { benefit_id: BEN_ID } },
			],
			[
				"products.benefits.detach",
				{ params: { id: PROD_ID, benefitId: BEN_ID } },
			],
			["benefits.delete", { params: { id: BEN_ID } }],
		]);
		// Delete answers the removal itself; every other write reads the benefit after.
		expect(
			calls.filter((call) => call.op === "detail").map((call) => call.context),
		).toEqual([
			{ params: { id: BEN_ID } },
			{ params: { id: BEN_ID } },
			{ params: { id: BEN_ID } },
		]);
	});

	it("refuses a malformed id or payload before any callable", async () => {
		const { api, detailOf, calls } = benefitApi(refuse);

		for (const pending of [
			updateBenefit(api, "ben_zzz", { active: false }, detailOf),
			updateBenefit(api, PROD_ID, { active: false }, detailOf),
			deleteBenefit(api, "nope"),
			attachBenefitProduct(api, "ben_zzz", { productId: PROD_ID }, detailOf),
			detachBenefitProduct(api, "ben_zzz", PROD_ID, detailOf),
		]) {
			expect((await rejection(pending)).code).toBe("unknown_benefit");
		}

		for (const pending of [
			createBenefit(api, { ...creditsInput, slug: "API Credits" }, detailOf),
			createBenefit(api, { ...creditsInput, type: "PHYSICAL" }, detailOf),
			createBenefit(
				api,
				{ ...creditsInput, properties: { meter_slug: "api-calls" } },
				detailOf,
			),
			updateBenefit(api, BEN_ID, {}, detailOf),
			attachBenefitProduct(api, BEN_ID, {}, detailOf),
			attachBenefitProduct(api, BEN_ID, { productId: BEN_ID }, detailOf),
			detachBenefitProduct(api, BEN_ID, "prod_zzz", detailOf),
		]) {
			expect((await rejection(pending)).code).toBe("invalid_input");
		}
		expect(calls).toEqual([]);
	});

	it("maps each SDK refusal to its code and Studio's sentence", async () => {
		const cases: Array<
			[
				number,
				string,
				string,
				(api: DomainWriteCallables, detailOf: BenefitDetailOf) => unknown,
				string,
				string,
			]
		> = [
			[
				409,
				"BENEFIT_SLUG_CONFLICT",
				"A benefit with slug 'api-credits' already exists",
				(api, detailOf) => createBenefit(api, creditsInput, detailOf),
				"invalid_input",
				SLUG_TAKEN,
			],
			[
				409,
				"BENEFIT_HAS_ACTIVE_GRANTS",
				`Benefit ${BEN_ID} has 2 active grant(s) and cannot be deleted`,
				(api) => deleteBenefit(api, BEN_ID),
				"invalid_input",
				HELD,
			],
			[
				422,
				"BENEFIT_INVALID_PROPERTIES",
				"Invalid properties for CREDITS benefit: Too small",
				(api, detailOf) =>
					updateBenefit(api, BEN_ID, { properties: { units: 0 } }, detailOf),
				"invalid_input",
				BAD_PROPERTIES,
			],
			[
				400,
				"BENEFIT_TYPE_IMMUTABLE",
				"A benefit's type cannot be changed",
				(api, detailOf) =>
					updateBenefit(api, BEN_ID, { type: "CUSTOM" }, detailOf),
				"invalid_input",
				TYPE_FIXED,
			],
			[
				400,
				"BENEFIT_SLUG_IMMUTABLE",
				"A benefit's slug cannot be changed",
				(api, detailOf) =>
					updateBenefit(api, BEN_ID, { slug: "credits" }, detailOf),
				"invalid_input",
				SLUG_FIXED,
			],
			[
				409,
				"BENEFIT_ALREADY_ATTACHED",
				`Benefit ${BEN_ID} is already attached to product ${PROD_ID}`,
				(api, detailOf) =>
					attachBenefitProduct(api, BEN_ID, { productId: PROD_ID }, detailOf),
				"invalid_input",
				ALREADY_ATTACHED,
			],
			[
				404,
				"BENEFIT_NOT_ATTACHED",
				`Benefit ${BEN_ID} is not attached to product ${PROD_ID}`,
				(api, detailOf) => detachBenefitProduct(api, BEN_ID, PROD_ID, detailOf),
				"invalid_input",
				NOT_ATTACHED,
			],
			[
				404,
				"PRODUCT_NOT_FOUND",
				`Product ${PROD_ID} not found`,
				(api, detailOf) =>
					attachBenefitProduct(api, BEN_ID, { productId: PROD_ID }, detailOf),
				"invalid_input",
				NO_PRODUCT,
			],
			[
				404,
				"BENEFIT_NOT_FOUND",
				`Benefit ${BEN_ID} not found`,
				(api, detailOf) =>
					updateBenefit(api, BEN_ID, { active: true }, detailOf),
				"unknown_benefit",
				`Benefit ${BEN_ID} not found`,
			],
			[
				404,
				"BENEFIT_NOT_FOUND",
				`Benefit ${BEN_ID} not found`,
				(api, detailOf) =>
					attachBenefitProduct(api, BEN_ID, { productId: PROD_ID }, detailOf),
				"unknown_benefit",
				`Benefit ${BEN_ID} not found`,
			],
			[
				404,
				"NOT_FOUND",
				`Benefit ${BEN_ID} not found`,
				(api) => deleteBenefit(api, BEN_ID),
				"unknown_benefit",
				`Benefit ${BEN_ID} not found`,
			],
		];

		for (const [status, sdkCode, sentence, write, code, message] of cases) {
			const { api, detailOf, calls } = benefitApi(async () => {
				throw apiError(status, sdkCode, sentence);
			});
			const error = await rejection(Promise.resolve(write(api, detailOf)));
			expect([sdkCode, error.code, error.message]).toEqual([
				sdkCode,
				code,
				message,
			]);
			expect(calls.some((call) => call.op === "detail")).toBe(false);
		}
	});

	it("refuses to put an answer that is not a benefit on the wire", async () => {
		const { api, detailOf, calls } = benefitApi(async () => ({
			object: "list",
			data: [],
		}));

		for (const pending of [
			createBenefit(api, creditsInput, detailOf),
			updateBenefit(api, BEN_ID, { active: false }, detailOf),
			deleteBenefit(api, BEN_ID),
		]) {
			expect((await rejection(pending)).code).toBe("write_failed");
		}
		expect(calls.some((call) => call.op === "detail")).toBe(false);
	});

	it("answers a write that happened from its own answer when the detail read fails", async () => {
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		const fromAnswer: BenefitDetail = {
			benefit: {
				id: BEN_ID,
				name: "API credits",
				slug: "api-credits",
				type: "CREDITS",
				state: "inactive",
				description: null,
				productCount: 0,
				grantedCount: 0,
				createdAt: new Date(1_789_000_000_000).toISOString(),
				properties: { meter_slug: "api-calls", units: 1000 },
				metadata: { team: "growth" },
				updatedAt: new Date(1_789_000_060_000).toISOString(),
				deletedAt: null,
			},
			products: [],
			grantCounts: { PENDING: 0, GRANTED: 0, FAILED: 0, REVOKED: 0 },
			grants: [],
			files: [],
			events: [],
		};

		try {
			const { api, detailOf } = benefitApi(async () => sdkBenefit, unreadable);
			expect(await createBenefit(api, creditsInput, detailOf)).toEqual(
				fromAnswer,
			);
			expect(
				await updateBenefit(api, BEN_ID, { active: false }, detailOf),
			).toEqual(fromAnswer);

			// Attach answers the product link with the benefit embedded.
			const attach = benefitApi(
				async () => ({
					object: "product_benefit",
					product_id: PROD_ID,
					benefit_id: BEN_ID,
					benefit: sdkBenefit,
					created_at: 1_789_000_120,
				}),
				unreadable,
			);
			expect(
				await attachBenefitProduct(
					attach.api,
					BEN_ID,
					{ productId: PROD_ID },
					attach.detailOf,
				),
			).toEqual(fromAnswer);

			expect(logged).toHaveBeenCalledWith(
				expect.stringContaining("the detail read failed"),
			);
		} finally {
			logged.mockRestore();
		}
	});

	it("keeps the detail read's error when the answer has no benefit to stand in", async () => {
		const { api, detailOf } = benefitApi(
			async () => ({
				id: PROD_ID,
				benefit_id: BEN_ID,
				object: "product_benefit",
				detached: true,
			}),
			unreadable,
		);

		await expect(
			detachBenefitProduct(api, BEN_ID, PROD_ID, detailOf),
		).rejects.toThrow("the detail read failed");
	});
});

const writeSkip = integrationUnavailableReason() ?? redisUnavailableReason();

describe.skipIf(writeSkip !== null)(
	"benefit writes (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let cache: TestRedis;
		let client: Redis;
		/** Booted like a user's app, since the refusals under test are the SDK's. */
		let senly: {
			$context: Promise<DomainContext>;
			$api: DomainWriteCallables;
			$queues: Promise<Record<string, { close(): Promise<void> }> | undefined>;
		};
		let ctx: DomainContext;
		let detailOf: BenefitDetailOf;
		let ada = "";
		let credits = "";
		let flag = "";

		/** The columns hold the bare uuid, not the prefixed public id. */
		const rowId = (publicId: string) => publicId.replace(/^[a-z]+_/, "");
		const eventTypes = (found: BenefitDetail): string[] =>
			found.events.map((event) => event.type);

		beforeAll(async () => {
			kit = await createTestDatabase();
			cache = await createTestRedis();

			// Same switches launchStudio sets: studio mode skips schedulers and env validation.
			process.env.SENLY_STUDIO = "1";
			process.env.NODE_ENV = "development";
			client = new Redis({ host: cache.host, port: cache.port });

			// SAFETY: the instance's public type is `Payment`, which studio never imports, so the suite reads it structurally.
			senly = createSenly({
				appName: "studio-benefit-writes-test",
				baseURL: "http://127.0.0.1:4983",
				secret: "studio-benefit-writes-test-secret",
				database: kit.pool,
				// SAFETY: bridges ioredis' overloaded signatures onto the adapter's structural client, as the core suites do.
				redis: ioRedisAdapter({ client: client as never }),
			} as never) as never;

			ctx = await senly.$context;
			detailOf = (id) => readBenefitDetail(ctx, id);

			ada = (
				await kit.internalAdapter.createCustomer({
					email: "ada@example.com",
					first_name: "Ada",
					last_name: "Lovelace",
				})
			).id;
		}, 240_000);

		afterAll(async () => {
			// BullMQ queues hold ioredis connections; close them or the suite hangs.
			const queues = await senly?.$queues;
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			client?.disconnect();
			await cache?.teardown();
			await kit?.teardown();
		});

		it("creates a benefit of each local type, evented and audited like an api write", async () => {
			const cases: Array<[string, Record<string, unknown>]> = [
				["CUSTOM", { note: "Priority email support" }],
				["CREDITS", { meter_slug: "api-calls", units: 1000 }],
				["LICENSE_KEYS", { prefix: "READER", limit_activations: 3 }],
				["FEATURE_FLAG", { flag: "beta-dashboard" }],
			];

			for (const [type, properties] of cases) {
				const slug = `${type.toLowerCase().replace(/_/g, "-")}-benefit`;
				const created = await createBenefit(
					senly.$api,
					{
						type,
						name: `${type} benefit`,
						slug,
						description: `A ${type} benefit`,
						properties,
						metadata: { source: "studio" },
					},
					detailOf,
				);
				expect(created.benefit, type).toMatchObject({
					id: expect.stringMatching(/^ben_[0-9a-f-]{36}$/i),
					name: `${type} benefit`,
					slug,
					type,
					state: "active",
					description: `A ${type} benefit`,
					productCount: 0,
					grantedCount: 0,
					properties,
					metadata: { source: "studio" },
					deletedAt: null,
				});
				expect(created.products, type).toEqual([]);
				expect(eventTypes(created), type).toEqual(["benefit.created"]);

				const audits = await kit.pool.query<{ count: number }>(
					`select count(*)::int as count from audit_logs
					 where object_type = 'benefit' and object_id = $1`,
					[rowId(created.benefit.id)],
				);
				expect(audits.rows[0]?.count, type).toBe(1);

				if (type === "CREDITS") credits = created.benefit.id;
				if (type === "FEATURE_FLAG") flag = created.benefit.id;
			}
		});

		it("refuses a taken slug without adding a benefit", async () => {
			const taken = await rejection(
				createBenefit(
					senly.$api,
					{
						type: "FEATURE_FLAG",
						name: "Another flag",
						slug: "feature-flag-benefit",
						properties: { flag: "other" },
					},
					detailOf,
				),
			);
			expect([taken.code, taken.message]).toEqual([
				"invalid_input",
				SLUG_TAKEN,
			]);

			const rows = await kit.pool.query<{ count: number }>(
				"select count(*)::int as count from benefits",
			);
			expect(rows.rows[0]?.count).toBe(4);
		});

		it("deactivates, edits and reactivates a benefit, and refuses its type, slug and bad properties", async () => {
			const inactive = await updateBenefit(
				senly.$api,
				credits,
				{ active: false },
				detailOf,
			);
			expect(inactive.benefit.state).toBe("inactive");
			expect(eventTypes(inactive)[0]).toBe("benefit.updated");

			const edited = await updateBenefit(
				senly.$api,
				credits,
				{
					name: "Monthly API credits",
					description: null,
					properties: { meter_slug: "api-calls", units: 5000 },
					active: true,
				},
				detailOf,
			);
			expect(edited.benefit).toMatchObject({
				id: credits,
				name: "Monthly API credits",
				slug: "credits-benefit",
				type: "CREDITS",
				state: "active",
				description: null,
				properties: { meter_slug: "api-calls", units: 5000 },
			});

			const cases: Array<[Record<string, unknown>, string]> = [
				[{ type: "CUSTOM" }, TYPE_FIXED],
				[{ slug: "credits" }, SLUG_FIXED],
				[{ properties: { meter_slug: "api-calls", units: 0 } }, BAD_PROPERTIES],
				[{ properties: { flag: "beta" } }, BAD_PROPERTIES],
			];
			for (const [patch, message] of cases) {
				const refused = await rejection(
					updateBenefit(senly.$api, credits, patch, detailOf),
				);
				expect([refused.code, refused.message], JSON.stringify(patch)).toEqual([
					"invalid_input",
					message,
				]);
			}
			const unchanged = await readBenefitDetail(ctx, credits);
			expect(unchanged.benefit.properties).toEqual({
				meter_slug: "api-calls",
				units: 5000,
			});
		});

		it("attaches a benefit to a product and detaches it, refusing a repeat of each", async () => {
			const product = await createProduct(senly.$api, { name: "Reader" });

			const attached = await attachBenefitProduct(
				senly.$api,
				flag,
				{ productId: product.id },
				detailOf,
			);
			expect(attached.benefit.productCount).toBe(1);
			expect(attached.products).toEqual([
				{ id: product.id, name: "Reader", active: true },
			]);

			const again = await rejection(
				attachBenefitProduct(
					senly.$api,
					flag,
					{ productId: product.id },
					detailOf,
				),
			);
			expect([again.code, again.message]).toEqual([
				"invalid_input",
				ALREADY_ATTACHED,
			]);

			const stranger = await rejection(
				attachBenefitProduct(
					senly.$api,
					flag,
					{ productId: "prod_0199a0a0-0000-7000-8000-00000000dead" },
					detailOf,
				),
			);
			expect([stranger.code, stranger.message]).toEqual([
				"invalid_input",
				NO_PRODUCT,
			]);

			const detached = await detachBenefitProduct(
				senly.$api,
				flag,
				product.id,
				detailOf,
			);
			expect(detached.benefit.productCount).toBe(0);
			expect(detached.products).toEqual([]);

			const gone = await rejection(
				detachBenefitProduct(senly.$api, flag, product.id, detailOf),
			);
			expect([gone.code, gone.message]).toEqual([
				"invalid_input",
				NOT_ATTACHED,
			]);
		});

		it("refuses to delete a benefit a customer holds, then deletes it once the grant is revoked", async () => {
			const grant = await kit.pool.query<{ id: string }>(
				`insert into benefit_grants
				 (id, benefit_id, customer_id, status, granted_at, updated_at)
				 values (gen_random_uuid(), $1, $2, 'GRANTED', now(), now())
				 returning id`,
				[rowId(credits), rowId(ada)],
			);
			const grantId = grant.rows[0]?.id ?? "";

			const held = await readBenefitDetail(ctx, credits);
			expect(held.benefit.grantedCount).toBe(1);
			expect(held.grantCounts.GRANTED).toBe(1);

			const refused = await rejection(deleteBenefit(senly.$api, credits));
			expect([refused.code, refused.message]).toEqual(["invalid_input", HELD]);
			expect((await readBenefitDetail(ctx, credits)).benefit.state).toBe(
				"active",
			);

			await kit.pool.query(
				`update benefit_grants set status = 'REVOKED', revoked_at = now()
				 where id = $1`,
				[grantId],
			);
			expect(await deleteBenefit(senly.$api, credits)).toEqual({
				id: credits,
				deleted: true,
			});

			const removed = await readBenefitDetail(ctx, credits);
			expect(removed.benefit.state).toBe("deleted");
			expect(removed.benefit.deletedAt).not.toBeNull();
			expect(removed.grantCounts.REVOKED).toBe(1);
			expect(eventTypes(removed)[0]).toBe("benefit.deleted");

			const again = await rejection(deleteBenefit(senly.$api, credits));
			expect(again.code).toBe("unknown_benefit");
			const edit = await rejection(
				updateBenefit(senly.$api, credits, { active: false }, detailOf),
			);
			expect(edit.code).toBe("unknown_benefit");
		});

		it("names a benefit that does not exist unknown_benefit", async () => {
			const missing = "ben_0199a0a0-0000-7000-8000-00000000beef";
			for (const pending of [
				updateBenefit(senly.$api, missing, { active: false }, detailOf),
				deleteBenefit(senly.$api, missing),
			]) {
				expect((await rejection(pending)).code).toBe("unknown_benefit");
			}
		});
	},
);
