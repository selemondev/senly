import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import type { DomainContext } from "../src/lanes/domain";
import {
	benefitGrantListQuerySchema,
	benefitListQuerySchema,
} from "../src/lanes/domain/contract";
import type {
	BenefitGrantListQueryInput,
	BenefitGrantSummary,
	BenefitListQueryInput,
	BenefitSummary,
} from "../src/lanes/domain/contract";
import {
	DOMAIN_ERROR_STATUS,
	StudioDomainError,
} from "../src/lanes/domain/errors";
import {
	readBenefitDetail,
	readBenefitGrantDetail,
	readBenefitGrants,
	readBenefits,
	readCustomerDetail,
	readProductDetail,
} from "../src/lanes/domain/read";

const skip = integrationUnavailableReason();

const uuid = (tail: string): string =>
	`00000000-0000-4000-8000-${tail.padStart(12, "0")}`;

const BASE = Date.parse("2026-09-20T09:00:00Z");
const MINUTE = 60_000;
const createdAt = (minutes: number): Date => new Date(BASE + minutes * MINUTE);

type SeedBenefit = {
	n: number;
	type: string;
	name: string;
	slug: string;
	active: boolean;
	deleted: boolean;
};

// Ids ascend with created_at, as uuidv7 ids do, so "newest first" is one exact order.
const BENEFITS: SeedBenefit[] = [
	{
		n: 1,
		type: "CUSTOM",
		name: "Priority support",
		slug: "support-priority",
		active: true,
		deleted: false,
	},
	{
		n: 2,
		type: "LICENSE_KEYS",
		name: "Reader licence",
		slug: "reader-licence",
		active: true,
		deleted: false,
	},
	{
		n: 3,
		type: "DISCORD",
		name: "Discord community",
		slug: "discord-community",
		active: true,
		deleted: false,
	},
	{
		n: 4,
		type: "FILE_DOWNLOADS",
		name: "Starter kit files",
		slug: "starter-kit",
		active: true,
		deleted: false,
	},
	{
		n: 5,
		type: "FEATURE_FLAG",
		name: "Beta reports",
		slug: "beta-reports",
		active: false,
		deleted: false,
	},
	{
		n: 6,
		type: "FEATURE_FLAG",
		name: "Legacy reports",
		slug: "legacy-reports",
		active: false,
		deleted: true,
	},
	{
		n: 7,
		type: "SLACK_CONNECT",
		name: "Slack channel",
		slug: "slack-connect",
		active: true,
		deleted: false,
	},
];

const benefitUuid = (n: number): string => uuid(`900${n}`);
const ben = (n: number): string => `ben_${benefitUuid(n)}`;
const grantUuid = (n: number): string => uuid(`910${n}`);
const gr = (n: number): string => `bgr_${grantUuid(n)}`;

const PRODUCT_GROWTH = uuid("a001");
const PRODUCT_SCALE = uuid("a002");
const PRODUCT_REMOVED = uuid("a003");
const SUBSCRIPTION = uuid("b001");
const PAYMENT_INTENT = uuid("c001");

const FULFILLMENT_G5_DISCORD = uuid("9201");
const FULFILLMENT_G6_DISCORD = uuid("9202");
const FULFILLMENT_G7_SLACK = uuid("9203");
const FULFILLMENT_G7_DISCORD = uuid("9204");
const FULFILLMENT_G8_SLACK = uuid("9205");
const FULFILLMENT_G8_DISCORD = uuid("9206");

const FILE_GUIDE = uuid("9301");
const FILE_TEMPLATES = uuid("9302");
const FILE_ON_CUSTOM = uuid("9303");

const LICENSE_KEY = uuid("9401");
const RAW_LICENSE_KEY = "READ-7Q2M-RAW-SECRET-9K4D";

const EVENT_B1_CREATED = uuid("e001");
const EVENT_B1_UPDATED = uuid("e002");
const EVENT_B2_CREATED = uuid("e003");
const EVENT_G7_GRANTED = uuid("e004");
const EVENT_G7_SLACK_FAILED = uuid("e005");
const EVENT_G5_GRANTED = uuid("e006");

const rejection = async (
	run: () => Promise<unknown>,
): Promise<StudioDomainError> => {
	try {
		await run();
	} catch (error) {
		if (error instanceof StudioDomainError) return error;
		throw error;
	}
	throw new Error("expected the read to reject, but it resolved");
};

describe.skipIf(skip !== null)(
	"studio domain benefit reads (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let ctx: DomainContext;
		let ada = "";
		let brian = "";
		let dana = "";

		const list = (query: BenefitListQueryInput) =>
			readBenefits(ctx, benefitListQuerySchema.parse(query));
		const grants = (query: BenefitGrantListQueryInput) =>
			readBenefitGrants(ctx, benefitGrantListQuerySchema.parse(query));
		const ids = (rows: Array<BenefitSummary | BenefitGrantSummary>): string[] =>
			rows.map((row) => row.id);
		const bare = (id: string): string => id.replace(/^[a-z]+_/, "");

		beforeAll(async () => {
			kit = await createTestDatabase();

			ada = (
				await kit.internalAdapter.createCustomer({
					email: "ada@example.com",
					first_name: "Ada",
					last_name: "Lovelace",
				})
			).id;
			brian = (
				await kit.internalAdapter.createCustomer({
					email: "brian@example.com",
					first_name: "Brian",
					last_name: "Kernighan",
				})
			).id;
			dana = (
				await kit.internalAdapter.createCustomer({
					email: "dana@example.com",
					first_name: "Dana",
				})
			).id;

			for (const benefit of BENEFITS) {
				await kit.pool.query(
					`insert into benefits
					 (id, type, name, slug, description, properties, active, metadata,
					  deleted, deleted_at, created_at, updated_at)
					 values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8::jsonb, $9, $10, $11, $12)`,
					[
						benefitUuid(benefit.n),
						benefit.type,
						benefit.name,
						benefit.slug,
						benefit.n === 1 ? "Faster replies" : null,
						JSON.stringify(
							benefit.n === 1 ? { note: "Reply within 4 hours" } : {},
						),
						benefit.active,
						JSON.stringify({ seed: benefit.n }),
						benefit.deleted,
						benefit.deleted ? createdAt(benefit.n + 90) : null,
						createdAt(benefit.n),
						createdAt(benefit.n + 5),
					],
				);
			}

			for (const product of [
				{ id: PRODUCT_GROWTH, name: "Growth", active: true, deleted: false },
				{ id: PRODUCT_SCALE, name: "Scale", active: false, deleted: false },
				{ id: PRODUCT_REMOVED, name: "Removed", active: true, deleted: true },
			]) {
				await kit.pool.query(
					`insert into products (id, name, normalized_name, active, deleted, updated_at)
					 values ($1, $2, $3, $4, $5, now())`,
					[
						product.id,
						product.name,
						product.name.toLowerCase(),
						product.active,
						product.deleted,
					],
				);
			}

			// Inserted in attach order; the bigserial id records it.
			for (const [product, benefit] of [
				[PRODUCT_GROWTH, 1],
				[PRODUCT_SCALE, 1],
				[PRODUCT_REMOVED, 1],
				[PRODUCT_GROWTH, 3],
				[PRODUCT_GROWTH, 4],
				[PRODUCT_GROWTH, 6],
				[PRODUCT_SCALE, 7],
				[PRODUCT_SCALE, 5],
			] as const) {
				await kit.pool.query(
					`insert into product_benefits (product_id, benefit_id) values ($1, $2)`,
					[product, benefitUuid(benefit)],
				);
			}

			await kit.pool.query(
				`insert into subscriptions
				 (id, customer_id, status, current_period_start, current_period_end, updated_at)
				 values ($1, $2, 'ACTIVE', now(), now() + interval '30 days', now())`,
				[SUBSCRIPTION, bare(ada)],
			);
			await kit.pool.query(
				`insert into payment_intents
				 (id, customer_id, amount, currency, phone_number, payment_provider, status, completed_at, updated_at)
				 values ($1, $2, 1500, 'KES', '+254700000002', 'DARAJA', 'SUCCEEDED', now(), now())`,
				[PAYMENT_INTENT, bare(brian)],
			);

			for (const grant of [
				{ n: 1, benefit: 1, owner: "ada", status: "GRANTED", sub: true },
				{ n: 2, benefit: 1, owner: "brian", status: "REVOKED", intent: true },
				{
					n: 3,
					benefit: 2,
					owner: "ada",
					status: "FAILED",
					error: "License key prefix is taken",
				},
				{ n: 4, benefit: 2, owner: "brian", status: "GRANTED" },
				{ n: 5, benefit: 3, owner: "ada", status: "GRANTED" },
				{ n: 6, benefit: 3, owner: "brian", status: "PENDING" },
				{ n: 7, benefit: 7, owner: "ada", status: "GRANTED" },
				{ n: 8, benefit: 7, owner: "brian", status: "GRANTED" },
				{ n: 9, benefit: 6, owner: "ada", status: "REVOKED" },
				{ n: 10, benefit: 3, owner: "dana", status: "GRANTED" },
				{ n: 11, benefit: 7, owner: "dana", status: "REVOKED" },
			] as const) {
				const error = "error" in grant ? grant.error : null;
				await kit.pool.query(
					`insert into benefit_grants
					 (id, benefit_id, customer_id, subscription_id, payment_intent_id, status,
					  granted_at, revoked_at, properties, error, created_at, updated_at)
					 values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12)`,
					[
						grantUuid(grant.n),
						benefitUuid(grant.benefit),
						bare({ ada, brian, dana }[grant.owner]),
						"sub" in grant ? SUBSCRIPTION : null,
						"intent" in grant ? PAYMENT_INTENT : null,
						grant.status,
						grant.status === "GRANTED" || grant.status === "REVOKED"
							? createdAt(20 + grant.n)
							: null,
						grant.status === "REVOKED" ? createdAt(40 + grant.n) : null,
						JSON.stringify(grant.benefit === 2 ? { prefix: "READ" } : {}),
						error,
						createdAt(20 + grant.n),
						createdAt(30 + grant.n),
					],
				);
			}

			for (const [index, fulfillment] of [
				{
					id: FULFILLMENT_G5_DISCORD,
					grant: 5,
					provider: "DISCORD",
					status: "DELIVERED",
				},
				{
					id: FULFILLMENT_G6_DISCORD,
					grant: 6,
					provider: "DISCORD",
					status: "PENDING",
				},
				{
					id: FULFILLMENT_G7_SLACK,
					grant: 7,
					provider: "SLACK_CONNECT",
					status: "FAILED",
					attempts: 3,
					lastError: "Slack API error: restricted_action",
				},
				{
					id: FULFILLMENT_G7_DISCORD,
					grant: 7,
					provider: "DISCORD",
					status: "DELIVERED",
				},
				{
					id: FULFILLMENT_G8_SLACK,
					grant: 8,
					provider: "SLACK_CONNECT",
					status: "DELIVERED",
				},
				{
					id: FULFILLMENT_G8_DISCORD,
					grant: 8,
					provider: "DISCORD",
					status: "PENDING",
				},
			].entries()) {
				await kit.pool.query(
					`insert into benefit_fulfillments
					 (id, benefit_grant_id, provider, status, external_ref, attempts, last_error,
					  delivered_at, metadata, created_at, updated_at)
					 values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11)`,
					[
						fulfillment.id,
						grantUuid(fulfillment.grant),
						fulfillment.provider,
						fulfillment.status,
						fulfillment.status === "DELIVERED" ? `ref-${index + 1}` : null,
						"attempts" in fulfillment ? fulfillment.attempts : 1,
						"lastError" in fulfillment ? fulfillment.lastError : null,
						fulfillment.status === "DELIVERED" ? createdAt(60 + index) : null,
						JSON.stringify({ access_token: "never-shown" }),
						createdAt(50 + index),
						createdAt(55 + index),
					],
				);
			}

			for (const [index, file] of [
				{
					id: FILE_GUIDE,
					benefit: 4,
					filename: "guide.pdf",
					size: 2048,
					contentType: "application/pdf",
				},
				{
					id: FILE_TEMPLATES,
					benefit: 4,
					filename: "templates.zip",
					size: 1_048_576,
					contentType: null,
				},
				{
					id: FILE_ON_CUSTOM,
					benefit: 1,
					filename: "stray.txt",
					size: 10,
					contentType: "text/plain",
				},
			].entries()) {
				await kit.pool.query(
					`insert into benefit_files
					 (id, benefit_id, storage_key, filename, size, content_type, created_at, updated_at)
					 values ($1, $2, $3, $4, $5, $6, $7, $7)`,
					[
						file.id,
						benefitUuid(file.benefit),
						`benefits/${file.filename}`,
						file.filename,
						file.size,
						file.contentType,
						createdAt(70 + index),
					],
				);
			}

			await kit.pool.query(
				`insert into license_keys
				 (id, benefit_grant_id, customer_id, key, display_key, status, expires_at,
				  created_at, updated_at)
				 values ($1, $2, $3, $4, 'READ-****-9K4D', 'GRANTED', $5, $6, $6)`,
				[
					LICENSE_KEY,
					grantUuid(4),
					bare(brian),
					RAW_LICENSE_KEY,
					createdAt(60 * 24 * 365),
					createdAt(65),
				],
			);

			for (const [n, event] of [
				{
					id: EVENT_B1_CREATED,
					type: "benefit.created",
					objectType: "benefit",
					objectId: benefitUuid(1),
				},
				{
					id: EVENT_B1_UPDATED,
					type: "benefit.updated",
					objectType: "benefit",
					objectId: benefitUuid(1),
				},
				{
					id: EVENT_B2_CREATED,
					type: "benefit.created",
					objectType: "benefit",
					objectId: benefitUuid(2),
				},
				{
					id: EVENT_G7_GRANTED,
					type: "benefit_grant.granted",
					objectType: "benefit_grant",
					objectId: grantUuid(7),
				},
				{
					id: EVENT_G7_SLACK_FAILED,
					type: "benefit_fulfillment.failed",
					objectType: "benefit_fulfillment",
					objectId: FULFILLMENT_G7_SLACK,
				},
				{
					id: EVENT_G5_GRANTED,
					type: "benefit_grant.granted",
					objectType: "benefit_grant",
					objectId: grantUuid(5),
				},
			].entries()) {
				await kit.pool.query(
					`insert into events
					 (id, type, data, object_type, object_id, api_version, idempotency_key,
					  delivery_count, successful_deliveries, failed_deliveries, created_at)
					 values ($1, $2, '{}'::jsonb, $3, $4, '2026-08-27', $5, 0, 0, 0, $6)`,
					[
						event.id,
						event.type,
						event.objectType,
						event.objectId,
						`benefit-read-${n}`,
						createdAt(80 + n),
					],
				);
			}

			ctx = { adapter: kit.adapter, internalAdapter: kit.internalAdapter };
		}, 180_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		describe("benefits list", () => {
			it("lists every live benefit newest first, and pages forward and back", async () => {
				const all = await list({});
				expect(ids(all.data)).toEqual([
					ben(7),
					ben(5),
					ben(4),
					ben(3),
					ben(2),
					ben(1),
				]);
				expect(all.hasMore).toBe(false);

				const first = await list({ limit: 2 });
				expect(ids(first.data)).toEqual([ben(7), ben(5)]);
				expect(first.hasMore).toBe(true);
				const second = await list({ limit: 2, startingAfter: ben(5) });
				expect(ids(second.data)).toEqual([ben(4), ben(3)]);
				expect(second.hasMore).toBe(true);
				const third = await list({ limit: 2, startingAfter: ben(3) });
				expect(ids(third.data)).toEqual([ben(2), ben(1)]);
				expect(third.hasMore).toBe(false);

				const back = await list({ limit: 2, endingBefore: ben(1) });
				expect(ids(back.data)).toEqual([ben(3), ben(2)]);
				expect(back.hasMore).toBe(true);
				const top = await list({ limit: 2, endingBefore: ben(4) });
				expect(ids(top.data)).toEqual([ben(7), ben(5)]);
				expect(top.hasMore).toBe(false);
			});

			it("filters by each state, with deleted benefits only under deleted", async () => {
				const active = await list({ state: "active" });
				expect(ids(active.data)).toEqual([
					ben(7),
					ben(4),
					ben(3),
					ben(2),
					ben(1),
				]);
				expect(active.data.every((row) => row.state === "active")).toBe(true);

				const inactive = await list({ state: "inactive" });
				expect(ids(inactive.data)).toEqual([ben(5)]);
				expect(inactive.data[0]?.state).toBe("inactive");

				const deleted = await list({ state: "deleted" });
				expect(ids(deleted.data)).toEqual([ben(6)]);
				expect(deleted.data[0]?.state).toBe("deleted");
			});

			it("filters by type, alone and with a state", async () => {
				expect(ids((await list({ type: "FEATURE_FLAG" })).data)).toEqual([
					ben(5),
				]);
				expect(
					ids((await list({ type: "FEATURE_FLAG", state: "deleted" })).data),
				).toEqual([ben(6)]);
				expect(ids((await list({ type: "DISCORD" })).data)).toEqual([ben(3)]);
				expect(await list({ type: "GITHUB_REPOSITORY" })).toEqual({
					data: [],
					hasMore: false,
				});
			});

			it("searches name or slug case-insensitively", async () => {
				expect(ids((await list({ search: "REPORTS" })).data)).toEqual([ben(5)]);
				expect(
					ids((await list({ search: "reports", state: "deleted" })).data),
				).toEqual([ben(6)]);
				expect(ids((await list({ search: "priority sup" })).data)).toEqual([
					ben(1),
				]);
				expect(ids((await list({ search: "Support-Pri" })).data)).toEqual([
					ben(1),
				]);
				expect(ids((await list({ search: "slack-conn" })).data)).toEqual([
					ben(7),
				]);
				expect(ids((await list({ search: "kit" })).data)).toEqual([ben(4)]);
				expect(
					ids((await list({ search: "reader", type: "CUSTOM" })).data),
				).toEqual([]);
				expect(await list({ search: "%" })).toEqual({
					data: [],
					hasMore: false,
				});
				expect(await list({ search: "_" })).toEqual({
					data: [],
					hasMore: false,
				});
			});

			it("pages a search newest first, both ways", async () => {
				const first = await list({ search: "-", limit: 4 });
				expect(ids(first.data)).toEqual([ben(7), ben(5), ben(4), ben(3)]);
				expect(first.hasMore).toBe(true);
				const second = await list({
					search: "-",
					limit: 4,
					startingAfter: ben(3),
				});
				expect(ids(second.data)).toEqual([ben(2), ben(1)]);
				expect(second.hasMore).toBe(false);

				const back = await list({
					search: "-",
					limit: 2,
					endingBefore: ben(2),
				});
				expect(ids(back.data)).toEqual([ben(4), ben(3)]);
				expect(back.hasMore).toBe(true);
			});

			it("counts live linked products and granted grants per benefit", async () => {
				const all = await list({});
				const counts = Object.fromEntries(
					all.data.map((row) => [row.id, [row.productCount, row.grantedCount]]),
				);
				expect(counts).toEqual({
					[ben(1)]: [2, 1],
					[ben(2)]: [0, 1],
					[ben(3)]: [1, 2],
					[ben(4)]: [1, 0],
					[ben(5)]: [1, 0],
					[ben(7)]: [1, 2],
				});

				expect(all.data.find((row) => row.id === ben(1))).toEqual({
					id: ben(1),
					name: "Priority support",
					slug: "support-priority",
					type: "CUSTOM",
					state: "active",
					description: "Faster replies",
					productCount: 2,
					grantedCount: 1,
					createdAt: createdAt(1).toISOString(),
				});

				const [deleted] = (await list({ state: "deleted" })).data;
				expect(deleted).toMatchObject({ productCount: 1, grantedCount: 0 });
			});
		});

		describe("grants list", () => {
			it("lists every grant newest first, and pages forward and back", async () => {
				const all = await grants({});
				expect(ids(all.data)).toEqual([
					gr(11),
					gr(10),
					gr(9),
					gr(8),
					gr(7),
					gr(6),
					gr(5),
					gr(4),
					gr(3),
					gr(2),
					gr(1),
				]);
				expect(all.hasMore).toBe(false);

				const first = await grants({ limit: 3 });
				expect(ids(first.data)).toEqual([gr(11), gr(10), gr(9)]);
				expect(first.hasMore).toBe(true);
				const second = await grants({ limit: 3, startingAfter: gr(9) });
				expect(ids(second.data)).toEqual([gr(8), gr(7), gr(6)]);
				expect(second.hasMore).toBe(true);

				const back = await grants({ limit: 3, endingBefore: gr(6) });
				expect(ids(back.data)).toEqual([gr(9), gr(8), gr(7)]);
				expect(back.hasMore).toBe(true);
				const top = await grants({ limit: 3, endingBefore: gr(9) });
				expect(ids(top.data)).toEqual([gr(11), gr(10)]);
				expect(top.hasMore).toBe(false);
			});

			it("filters by status", async () => {
				expect(ids((await grants({ status: "GRANTED" })).data)).toEqual([
					gr(10),
					gr(8),
					gr(7),
					gr(5),
					gr(4),
					gr(1),
				]);
				expect(ids((await grants({ status: "REVOKED" })).data)).toEqual([
					gr(11),
					gr(9),
					gr(2),
				]);
				expect(ids((await grants({ status: "PENDING" })).data)).toEqual([
					gr(6),
				]);
				expect(ids((await grants({ status: "FAILED" })).data)).toEqual([gr(3)]);
			});

			it("filters by benefit, a deleted one included, and by customer", async () => {
				expect(ids((await grants({ benefit: ben(1) })).data)).toEqual([
					gr(2),
					gr(1),
				]);
				expect(ids((await grants({ benefit: ben(6) })).data)).toEqual([gr(9)]);
				expect(await grants({ benefit: ben(4) })).toEqual({
					data: [],
					hasMore: false,
				});

				expect(ids((await grants({ customer: ada })).data)).toEqual([
					gr(9),
					gr(7),
					gr(5),
					gr(3),
					gr(1),
				]);
				expect(
					ids((await grants({ customer: brian, status: "GRANTED" })).data),
				).toEqual([gr(8), gr(4)]);
				expect(ids((await grants({ customer: dana })).data)).toEqual([
					gr(11),
					gr(10),
				]);
			});

			it("filters by the worst delivery of each grant", async () => {
				expect(ids((await grants({ fulfillment: "FAILED" })).data)).toEqual([
					gr(7),
				]);
				expect(ids((await grants({ fulfillment: "PENDING" })).data)).toEqual([
					gr(10),
					gr(8),
					gr(6),
				]);
				expect(ids((await grants({ fulfillment: "DELIVERED" })).data)).toEqual([
					gr(5),
				]);

				expect(
					ids(
						(await grants({ fulfillment: "PENDING", status: "GRANTED" })).data,
					),
				).toEqual([gr(10), gr(8)]);
				expect(
					ids((await grants({ fulfillment: "PENDING", customer: brian })).data),
				).toEqual([gr(8), gr(6)]);
				expect(
					await grants({ fulfillment: "DELIVERED", benefit: ben(1) }),
				).toEqual({
					data: [],
					hasMore: false,
				});
			});

			it("counts a granted delivered-type grant with no delivery row as pending", async () => {
				const pending = await grants({
					fulfillment: "PENDING",
					customer: dana,
				});
				expect(ids(pending.data)).toEqual([gr(10)]);
				expect(pending.data[0]?.fulfillmentStatus).toBe("PENDING");

				for (const fulfillment of ["DELIVERED", "FAILED"] as const) {
					expect(await grants({ fulfillment, customer: dana })).toEqual({
						data: [],
						hasMore: false,
					});
				}

				const revoked = await grants({ customer: dana, status: "REVOKED" });
				expect(ids(revoked.data)).toEqual([gr(11)]);
				expect(revoked.data[0]?.fulfillmentStatus).toBeNull();
			});

			it("pages a delivery filter both ways", async () => {
				const first = await grants({ fulfillment: "PENDING", limit: 1 });
				expect(ids(first.data)).toEqual([gr(10)]);
				expect(first.hasMore).toBe(true);
				const second = await grants({
					fulfillment: "PENDING",
					limit: 1,
					startingAfter: gr(10),
				});
				expect(ids(second.data)).toEqual([gr(8)]);
				expect(second.hasMore).toBe(true);
				const third = await grants({
					fulfillment: "PENDING",
					limit: 1,
					startingAfter: gr(8),
				});
				expect(ids(third.data)).toEqual([gr(6)]);
				expect(third.hasMore).toBe(false);

				const back = await grants({
					fulfillment: "PENDING",
					limit: 1,
					endingBefore: gr(6),
				});
				expect(ids(back.data)).toEqual([gr(8)]);
				expect(back.hasMore).toBe(true);
			});

			it("maps each row with its benefit, customer, source and worst delivery", async () => {
				const all = await grants({});
				const delivery = Object.fromEntries(
					all.data.map((row) => [row.id, row.fulfillmentStatus]),
				);
				expect(delivery).toEqual({
					[gr(1)]: null,
					[gr(2)]: null,
					[gr(3)]: null,
					[gr(4)]: null,
					[gr(5)]: "DELIVERED",
					[gr(6)]: "PENDING",
					[gr(7)]: "FAILED",
					[gr(8)]: "PENDING",
					[gr(9)]: null,
					[gr(10)]: "PENDING",
					[gr(11)]: null,
				});

				expect(all.data.find((row) => row.id === gr(2))).toEqual({
					id: gr(2),
					status: "REVOKED",
					benefitId: ben(1),
					benefitName: "Priority support",
					benefitType: "CUSTOM",
					customerId: brian,
					customerName: "Brian Kernighan",
					subscriptionId: null,
					paymentIntentId: `pi_${PAYMENT_INTENT}`,
					fulfillmentStatus: null,
					grantedAt: createdAt(22).toISOString(),
					revokedAt: createdAt(42).toISOString(),
					createdAt: createdAt(22).toISOString(),
				});
				expect(all.data.find((row) => row.id === gr(1))).toMatchObject({
					subscriptionId: `sub_${SUBSCRIPTION}`,
					paymentIntentId: null,
					customerName: "Ada Lovelace",
				});
				expect(all.data.find((row) => row.id === gr(9))).toMatchObject({
					benefitId: ben(6),
					benefitName: "Legacy reports",
					benefitType: "FEATURE_FLAG",
				});
				expect(all.data.find((row) => row.id === gr(6))).toMatchObject({
					status: "PENDING",
					grantedAt: null,
					revokedAt: null,
				});
			});
		});

		describe("benefit detail", () => {
			it("reads a benefit with its live products, grant counts, grants and events", async () => {
				const detail = await readBenefitDetail(ctx, ben(1));

				expect(detail.benefit).toEqual({
					id: ben(1),
					name: "Priority support",
					slug: "support-priority",
					type: "CUSTOM",
					state: "active",
					description: "Faster replies",
					productCount: 2,
					grantedCount: 1,
					createdAt: createdAt(1).toISOString(),
					properties: { note: "Reply within 4 hours" },
					metadata: { seed: 1 },
					updatedAt: createdAt(6).toISOString(),
					deletedAt: null,
				});
				expect(detail.products).toEqual([
					{ id: `prod_${PRODUCT_GROWTH}`, name: "Growth", active: true },
					{ id: `prod_${PRODUCT_SCALE}`, name: "Scale", active: false },
				]);
				expect(detail.grantCounts).toEqual({
					PENDING: 0,
					GRANTED: 1,
					FAILED: 0,
					REVOKED: 1,
				});
				expect(ids(detail.grants)).toEqual([gr(2), gr(1)]);
				expect(detail.grants[0]?.benefitName).toBe("Priority support");
				expect(detail.files).toEqual([]);
				expect(detail.events.map((event) => event.id)).toEqual([
					`evt_${EVENT_B1_UPDATED}`,
					`evt_${EVENT_B1_CREATED}`,
				]);
			});

			it("counts every grant status and lists files for file downloads only", async () => {
				const discord = await readBenefitDetail(ctx, ben(3));
				expect(discord.grantCounts).toEqual({
					PENDING: 1,
					GRANTED: 2,
					FAILED: 0,
					REVOKED: 0,
				});
				expect(discord.grants.map((row) => row.fulfillmentStatus)).toEqual([
					"PENDING",
					"PENDING",
					"DELIVERED",
				]);
				expect(discord.files).toEqual([]);

				const licence = await readBenefitDetail(ctx, ben(2));
				expect(licence.grantCounts).toEqual({
					PENDING: 0,
					GRANTED: 1,
					FAILED: 1,
					REVOKED: 0,
				});
				expect(licence.products).toEqual([]);
				expect(licence.events.map((event) => event.id)).toEqual([
					`evt_${EVENT_B2_CREATED}`,
				]);

				const files = await readBenefitDetail(ctx, ben(4));
				expect(files.files).toEqual([
					{
						id: `bfi_${FILE_GUIDE}`,
						filename: "guide.pdf",
						size: 2048,
						contentType: "application/pdf",
						createdAt: createdAt(70).toISOString(),
					},
					{
						id: `bfi_${FILE_TEMPLATES}`,
						filename: "templates.zip",
						size: 1_048_576,
						contentType: null,
						createdAt: createdAt(71).toISOString(),
					},
				]);
				expect(files.grants).toEqual([]);
				expect(files.events).toEqual([]);
			});

			it("opens a deleted benefit with its deletion time", async () => {
				const detail = await readBenefitDetail(ctx, ben(6));
				expect(detail.benefit).toMatchObject({
					id: ben(6),
					state: "deleted",
					deletedAt: createdAt(96).toISOString(),
					productCount: 1,
					grantedCount: 0,
				});
				expect(detail.products.map((row) => row.id)).toEqual([
					`prod_${PRODUCT_GROWTH}`,
				]);
				expect(detail.grantCounts.REVOKED).toBe(1);
				expect(ids(detail.grants)).toEqual([gr(9)]);
			});

			it("answers unknown_benefit for a missing or malformed id", async () => {
				for (const id of [
					`ben_${uuid("9fff")}`,
					benefitUuid(1),
					gr(1),
					"ben_zzz",
				]) {
					const error = await rejection(() => readBenefitDetail(ctx, id));
					expect(error.code, id).toBe("unknown_benefit");
					expect(DOMAIN_ERROR_STATUS[error.code]).toBe(404);
				}
			});
		});

		describe("grant detail", () => {
			it("reads a grant with its deliveries, worst delivery first, and its own events", async () => {
				const detail = await readBenefitGrantDetail(ctx, gr(7));

				expect(detail.grant).toEqual({
					id: gr(7),
					status: "GRANTED",
					benefitId: ben(7),
					benefitName: "Slack channel",
					benefitType: "SLACK_CONNECT",
					customerId: ada,
					customerName: "Ada Lovelace",
					subscriptionId: null,
					paymentIntentId: null,
					fulfillmentStatus: "FAILED",
					grantedAt: createdAt(27).toISOString(),
					revokedAt: null,
					createdAt: createdAt(27).toISOString(),
					error: null,
					properties: {},
					updatedAt: createdAt(37).toISOString(),
				});
				expect(detail.fulfillments).toEqual([
					{
						id: `bfl_${FULFILLMENT_G7_SLACK}`,
						provider: "SLACK_CONNECT",
						status: "FAILED",
						attempts: 3,
						lastError: "Slack API error: restricted_action",
						externalRef: null,
						deliveredAt: null,
						createdAt: createdAt(52).toISOString(),
						updatedAt: createdAt(57).toISOString(),
					},
					{
						id: `bfl_${FULFILLMENT_G7_DISCORD}`,
						provider: "DISCORD",
						status: "DELIVERED",
						attempts: 1,
						lastError: null,
						externalRef: "ref-4",
						deliveredAt: createdAt(63).toISOString(),
						createdAt: createdAt(53).toISOString(),
						updatedAt: createdAt(58).toISOString(),
					},
				]);
				expect(detail.licenseKeys).toEqual([]);
				expect(detail.events.map((event) => [event.id, event.type])).toEqual([
					[`evt_${EVENT_G7_GRANTED}`, "benefit_grant.granted"],
				]);
				expect(detail.events[0]).toMatchObject({
					objectType: "benefit_grant",
					objectId: grantUuid(7),
					createdAt: createdAt(83).toISOString(),
				});
				expect(JSON.stringify(detail)).not.toContain("never-shown");
			});

			it("shows a license key by its display key only", async () => {
				const detail = await readBenefitGrantDetail(ctx, gr(4));
				expect(detail.grant).toMatchObject({
					status: "GRANTED",
					benefitName: "Reader licence",
					customerName: "Brian Kernighan",
					fulfillmentStatus: null,
					properties: { prefix: "READ" },
				});
				expect(detail.fulfillments).toEqual([]);
				expect(detail.licenseKeys).toEqual([
					{
						id: `lk_${LICENSE_KEY}`,
						displayKey: "READ-****-9K4D",
						status: "GRANTED",
						expiresAt: createdAt(60 * 24 * 365).toISOString(),
						createdAt: createdAt(65).toISOString(),
					},
				]);
				expect(JSON.stringify(detail)).not.toContain(RAW_LICENSE_KEY);
				expect(detail.events).toEqual([]);
			});

			it("reads a granted delivered-type grant with no delivery row as pending", async () => {
				const pending = await readBenefitGrantDetail(ctx, gr(10));
				expect(pending.grant).toMatchObject({
					status: "GRANTED",
					benefitType: "DISCORD",
					fulfillmentStatus: "PENDING",
				});
				expect(pending.fulfillments).toEqual([]);

				const revoked = await readBenefitGrantDetail(ctx, gr(11));
				expect(revoked.grant).toMatchObject({
					status: "REVOKED",
					benefitType: "SLACK_CONNECT",
					fulfillmentStatus: null,
				});
			});

			it("carries a failed grant's error", async () => {
				const detail = await readBenefitGrantDetail(ctx, gr(3));
				expect(detail.grant).toMatchObject({
					status: "FAILED",
					error: "License key prefix is taken",
					grantedAt: null,
				});
			});

			it("answers unknown_benefit_grant for a missing or malformed id", async () => {
				for (const id of [
					`bgr_${uuid("9fff")}`,
					grantUuid(1),
					ben(1),
					"bgr_nope",
				]) {
					const error = await rejection(() => readBenefitGrantDetail(ctx, id));
					expect(error.code, id).toBe("unknown_benefit_grant");
					expect(DOMAIN_ERROR_STATUS[error.code]).toBe(404);
				}
			});
		});

		describe("related cards", () => {
			it("lists a customer's grants newest first on its detail", async () => {
				const adaDetail = await readCustomerDetail(ctx, ada);
				expect(ids(adaDetail.benefitGrants)).toEqual([
					gr(9),
					gr(7),
					gr(5),
					gr(3),
					gr(1),
				]);
				expect(adaDetail.benefitGrants[0]).toMatchObject({
					benefitName: "Legacy reports",
					customerName: "Ada Lovelace",
				});
				expect(adaDetail.benefitGrants[1]?.fulfillmentStatus).toBe("FAILED");

				const brianDetail = await readCustomerDetail(ctx, brian);
				expect(ids(brianDetail.benefitGrants)).toEqual([
					gr(8),
					gr(6),
					gr(4),
					gr(2),
				]);

				const danaDetail = await readCustomerDetail(ctx, dana);
				expect(
					danaDetail.benefitGrants.map((row) => [
						row.id,
						row.fulfillmentStatus,
					]),
				).toEqual([
					[gr(11), null],
					[gr(10), "PENDING"],
				]);
			});

			it("lists a product's live benefits in attach order on its detail", async () => {
				const growth = await readProductDetail(ctx, `prod_${PRODUCT_GROWTH}`);
				expect(growth.benefits).toEqual([
					{
						id: ben(1),
						name: "Priority support",
						type: "CUSTOM",
						state: "active",
					},
					{
						id: ben(3),
						name: "Discord community",
						type: "DISCORD",
						state: "active",
					},
					{
						id: ben(4),
						name: "Starter kit files",
						type: "FILE_DOWNLOADS",
						state: "active",
					},
				]);

				const scale = await readProductDetail(ctx, `prod_${PRODUCT_SCALE}`);
				expect(scale.benefits).toEqual([
					{
						id: ben(1),
						name: "Priority support",
						type: "CUSTOM",
						state: "active",
					},
					{
						id: ben(7),
						name: "Slack channel",
						type: "SLACK_CONNECT",
						state: "active",
					},
					{
						id: ben(5),
						name: "Beta reports",
						type: "FEATURE_FLAG",
						state: "inactive",
					},
				]);
			});
		});
	},
);
