import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import type { DomainContext } from "../src/lanes/domain";
import type { RelatedKey } from "../src/lanes/domain/related/contract";
import { decodeRelatedQuery } from "../src/lanes/domain/related/contract";
import { readRelated } from "../src/lanes/domain/related/read";
import { MPESA_REGISTRY } from "./support/payment-registry";

const skip = integrationUnavailableReason();

const MINUTE = 60_000;
const BASE = Date.parse("2026-09-14T12:00:00Z");
const at = (minutes: number): Date => new Date(BASE + minutes * MINUTE);

const KIND = {
	event: 7,
	benefit: 8,
	grant: 9,
	session: 10,
	product: 11,
	price: 12,
	subscription: 13,
	item: 14,
	meter: 15,
	discount: 16,
	redemption: 17,
	file: 18,
	fulfillment: 19,
	key: 20,
	usage: 21,
} as const;

const sid = (kind: number, n: number): string =>
	`00000000-0000-4000-${kind.toString(16).padStart(4, "0")}-${n.toString(16).padStart(12, "0")}`;

const SUBSCRIPTION_ITEMS = 130;

describe.skipIf(skip !== null)(
	"studio catalog related reads (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let ctx: DomainContext;
		let ada: string;
		let bob: string;
		let carol: string;

		const read = <K extends RelatedKey>(
			key: K,
			parent: string,
			params = "",
		) => {
			const decoded = decodeRelatedQuery(key, new URLSearchParams(params));
			if (!decoded.ok) throw new Error(decoded.issue.message);
			return readRelated(ctx, key, parent, decoded.query, new Date(BASE));
		};
		const ids = (page: { data: Array<{ id: string }> }): string[] =>
			page.data.map((row) => row.id);
		const price = (n: number): string => `price_${sid(KIND.price, n)}`;
		const product = (n: number): string => `prod_${sid(KIND.product, n)}`;
		const benefit = (n: number): string => `ben_${sid(KIND.benefit, n)}`;
		const grant = (n: number): string => `bgr_${sid(KIND.grant, n)}`;
		const discount = (n: number): string => `di_${sid(KIND.discount, n)}`;
		const meter = (n: number): string => `mtr_${sid(KIND.meter, n)}`;
		const sub = (n: number): string => `sub_${sid(KIND.subscription, n)}`;
		const session = (n: number): string => `cs_${sid(KIND.session, n)}`;
		const bare = (id: string): string => id.slice(id.indexOf("_") + 1);

		beforeAll(async () => {
			kit = await createTestDatabase();
			ada = (
				await kit.internalAdapter.createCustomer({
					email: "ada@example.com",
					first_name: "Ada",
					last_name: "Lovelace",
					phone_number: "+254700000001",
				})
			).id;
			bob = (
				await kit.internalAdapter.createCustomer({
					email: "bob@example.com",
					first_name: "Bob",
					last_name: "Shaw",
					phone_number: "+254700000002",
				})
			).id;
			carol = (
				await kit.internalAdapter.createCustomer({
					email: "carol@example.com",
					first_name: "Carol",
					last_name: "Njeri",
					phone_number: "+254700000003",
				})
			).id;
			const q = (sql: string, params: unknown[] = []) =>
				kit.pool.query(sql, params);

			for (const [n, name, deleted] of [
				[1, "Pro", false],
				[2, "Team", false],
				[3, "Gone", true],
			] as const) {
				await q(
					`insert into products (id, name, normalized_name, deleted, created_at, updated_at)
					 values ($1, $2, $3, $4, $5, now())`,
					[sid(KIND.product, n), name, name.toLowerCase(), deleted, at(n)],
				);
			}
			await q(
				`insert into meters (id, name, slug, event_name, aggregation, created_at, updated_at)
				 values ($1, 'API calls', 'api-calls', 'api.call', 'COUNT', now(), now())`,
				[sid(KIND.meter, 1)],
			);
			const priceRows: Array<
				[number, number, string, number, boolean, number | null, number | null]
			> = [
				[1, 1, "ONE_TIME", 1000, true, null, null],
				[2, 1, "RECURRING", 2000, false, null, null],
				[3, 1, "ONE_TIME", 3000, false, null, 3],
				[4, 1, "METERED", 500, true, 1, null],
				[5, 2, "ONE_TIME", 700, true, null, null],
				[10, 2, "RECURRING", 800, true, null, null],
				[11, 2, "ONE_TIME", 100, true, null, null],
			];
			for (const [
				n,
				productN,
				type,
				amount,
				active,
				meterN,
				archived,
			] of priceRows) {
				await q(
					`insert into prices
					 (id, product_id, meter_id, unit_amount, currency, type, model,
					  billing_interval, billing_interval_count, active, archived_at, created_at, updated_at)
					 values ($1, $2, $3, $4, 'KES', $5::price_type, 'FLAT',
					  $6::billing_interval_type, $7, $8, $9, $10, now())`,
					[
						sid(KIND.price, n),
						sid(KIND.product, productN),
						meterN === null ? null : sid(KIND.meter, meterN),
						amount,
						type,
						type === "ONE_TIME" ? null : "MONTH",
						type === "ONE_TIME" ? null : 1,
						active,
						archived === null ? null : at(archived),
						at(n),
					],
				);
			}

			for (const [n, name, slug, deleted] of [
				[1, "Alpha", "alpha", false],
				[2, "Beta", "beta-pack", false],
				[3, "Zeta", "zeta", true],
			] as const) {
				await q(
					`insert into benefits (id, type, name, slug, deleted, created_at, updated_at)
					 values ($1, 'CUSTOM', $2, $3, $4, $5, now())`,
					[sid(KIND.benefit, n), name, slug, deleted, at(n)],
				);
			}
			for (const [productN, benefitN] of [
				[1, 1],
				[1, 2],
				[1, 3],
				[2, 1],
				[3, 1],
			]) {
				await q(
					`insert into product_benefits (product_id, benefit_id) values ($1, $2)`,
					[sid(KIND.product, productN ?? 0), sid(KIND.benefit, benefitN ?? 0)],
				);
			}

			const grantRows: Array<
				[number, number, string, string, Date | null, Date | null]
			> = [
				[1, 1, ada, "GRANTED", at(10), null],
				[2, 1, bob, "PENDING", null, null],
				[3, 1, carol, "REVOKED", at(5), at(6)],
				[4, 2, bob, "GRANTED", at(7), null],
			];
			for (const [
				n,
				benefitN,
				customer,
				status,
				grantedAt,
				revokedAt,
			] of grantRows) {
				await q(
					`insert into benefit_grants
					 (id, benefit_id, customer_id, status, granted_at, revoked_at, created_at, updated_at)
					 values ($1, $2, $3, $4::benefit_grant_status, $5, $6, $7, now())`,
					[
						sid(KIND.grant, n),
						sid(KIND.benefit, benefitN),
						bare(customer),
						status,
						grantedAt,
						revokedAt,
						at(n),
					],
				);
			}
			for (const [n, filename, size, type] of [
				[1, "a.pdf", 300, "application/pdf"],
				[2, "b.png", 100, "image/png"],
				[3, "c.zip", 200, null],
			] as const) {
				await q(
					`insert into benefit_files
					 (id, benefit_id, storage_key, filename, size, content_type, created_at, updated_at)
					 values ($1, $2, $3, $4, $5, $6, $7, now())`,
					[
						sid(KIND.file, n),
						sid(KIND.benefit, 1),
						`key/${filename}`,
						filename,
						size,
						type,
						at(n),
					],
				);
			}
			await q(
				`insert into benefit_files (id, benefit_id, storage_key, filename, size, created_at, updated_at)
				 values ($1, $2, 'key/other', 'other.txt', 1, now(), now())`,
				[sid(KIND.file, 9), sid(KIND.benefit, 2)],
			);

			for (const [n, grantN, provider, status, ref, attempts] of [
				[1, 1, "DISCORD", "DELIVERED", "ref-aaa", 1],
				[2, 1, "GITHUB_REPOSITORY", "FAILED", null, 3],
				[3, 1, "SLACK_CONNECT", "PENDING", "ref-ccc", 0],
				[4, 4, "DISCORD", "PENDING", "ref-other", 0],
			] as const) {
				await q(
					`insert into benefit_fulfillments
					 (id, benefit_grant_id, provider, status, external_ref, attempts, last_error,
					  delivered_at, created_at, updated_at)
					 values ($1, $2, $3::benefit_fulfillment_provider, $4::benefit_fulfillment_status,
					  $5, $6, $7, $8, $9, now())`,
					[
						sid(KIND.fulfillment, n),
						sid(KIND.grant, grantN),
						provider,
						status,
						ref,
						attempts,
						status === "FAILED" ? "timeout" : null,
						status === "DELIVERED" ? at(n) : null,
						at(n),
					],
				);
			}
			for (const [n, grantN, display, status] of [
				[1, 1, "sk_...1111", "GRANTED"],
				[2, 1, "sk_...wxyz", "REVOKED"],
				[3, 1, "sk_...3333", "DISABLED"],
				[4, 4, "sk_...4444", "GRANTED"],
			] as const) {
				await q(
					`insert into license_keys
					 (id, benefit_grant_id, customer_id, key, display_key, key_sealed, status, created_at, updated_at)
					 values ($1, $2, $3, $4, $5, 'SEALED-SECRET', $6::license_key_status, $7, now())`,
					[
						sid(KIND.key, n),
						sid(KIND.grant, grantN),
						bare(ada),
						`RAWKEY-${n}`,
						display,
						status,
						at(n),
					],
				);
			}

			for (const n of [1, 2]) {
				await q(
					`insert into discounts
					 (id, code, normalized_code, value, amount_off, currency, minimum_amount, maximum_discount_amount, created_at, updated_at)
					 values ($1, $2, $3, 10, 10, 'KES', 0, 0, now(), now())`,
					[sid(KIND.discount, n), `SAVE${n}`, `save${n}`],
				);
			}
			for (const [n, name, customer, idem, canceled] of [
				[1, "api.call", ada, "idem-1", false],
				[2, "api.call", bob, "idem-2", false],
				[3, "api.call", ada, "idem-3", false],
				[4, "api.call", bob, "idem-4", false],
				[5, "api.call", ada, "idem-5", false],
				[6, "other.event", ada, "idem-6", false],
				[7, "api.call", ada, "idem-7", true],
			] as const) {
				await q(
					`insert into usage_events
					 (id, external_customer_id, customer_id, name, properties, idempotency_key,
					  timestamp, created_at, canceled_at)
					 values ($1, $2, $3, $4, '{"region":"ke"}'::jsonb, $5, $6, $7, $8)`,
					[
						sid(KIND.usage, n),
						customer === ada ? "ada-ext" : "bob-ext",
						bare(customer),
						name,
						idem,
						at(n * 10),
						at(n),
						canceled ? at(n) : null,
					],
				);
			}

			const eventParents: Array<[string, number, number]> = [
				["product", KIND.product, 1],
				["price", KIND.price, 1],
				["benefit", KIND.benefit, 1],
				["benefit_grant", KIND.grant, 1],
				["discount", KIND.discount, 1],
			];
			let eventN = 0;
			for (const [objectType, kind, parentN] of eventParents) {
				for (const type of ["x.created", "x.updated", "x.updated"]) {
					eventN += 1;
					await q(
						`insert into events (id, type, data, object_type, object_id, api_version, idempotency_key, created_at)
						 values ($1, $2, '{}'::jsonb, $3, $4, '2026-01-01', $5, $6)`,
						[
							sid(KIND.event, eventN),
							type,
							objectType,
							sid(kind, parentN),
							`evt-${eventN}`,
							at(eventN),
						],
					);
				}
				eventN += 1;
				await q(
					`insert into events (id, type, data, object_type, object_id, api_version, idempotency_key, created_at)
					 values ($1, 'x.other', '{}'::jsonb, $2, $3, '2026-01-01', $4, $5)`,
					[
						sid(KIND.event, eventN),
						objectType,
						sid(kind, 2),
						`evt-${eventN}`,
						at(eventN),
					],
				);
			}

			for (const [n, status, quantity] of [
				[1, "OPEN", 2],
				[2, "COMPLETE", 1],
				[3, "EXPIRED", 5],
				[4, "OPEN", 9],
			] as const) {
				await q(
					`insert into checkout_sessions
					 (currency, id, customer_id, customer_email, mode, status, expires_at, completed_at, created_at, updated_at)
					 values ('KES', $1, $2, $3, 'PAYMENT', $4::checkout_session_status, $5, $7, $6, now())`,
					[
						sid(KIND.session, n),
						bare(n === 2 ? bob : ada),
						n === 2 ? "bob@example.com" : "ada@example.com",
						status,
						at(500),
						at(n),
						status === "COMPLETE" ? at(n) : null,
					],
				);
				await q(
					`insert into checkout_session_line_items (session_id, price_id, quantity)
					 values ($1, $2, $3)`,
					[sid(KIND.session, n), sid(KIND.price, n === 4 ? 5 : 1), quantity],
				);
			}

			await q(
				`insert into subscriptions
				 (currency, id, customer_id, status, current_period_start, current_period_end, created_at, updated_at)
				 select 'KES', ('00000000-0000-4000-${KIND.subscription.toString(16).padStart(4, "0")}-' || lpad(to_hex(g), 12, '0'))::uuid,
				        case when g % 2 = 0 then $1::uuid else $2::uuid end,
				        'ACTIVE'::subscription_status_type,
				        $3::timestamptz + g * interval '1 minute',
				        $3::timestamptz + g * interval '1 day',
				        $3::timestamptz + g * interval '1 minute',
				        now()
				 from generate_series(1, ${SUBSCRIPTION_ITEMS}) as g`,
				[bare(ada), bare(bob), at(0)],
			);
			await q(
				`insert into subscription_items
				 (id, subscription_id, price_id, quantity, ended_at, created_at, updated_at)
				 select ('00000000-0000-4000-${KIND.item.toString(16).padStart(4, "0")}-' || lpad(to_hex(g), 12, '0'))::uuid,
				        ('00000000-0000-4000-${KIND.subscription.toString(16).padStart(4, "0")}-' || lpad(to_hex(g), 12, '0'))::uuid,
				        $1::uuid,
				        (g % 3) + 1,
				        null,
				        $2::timestamptz + g * interval '1 minute',
				        now()
				 from generate_series(1, ${SUBSCRIPTION_ITEMS}) as g`,
				[sid(KIND.price, 10), at(0)],
			);
			await q(
				`insert into subscription_items
				 (id, subscription_id, price_id, quantity, ended_at, created_at, updated_at)
				 values ($1, $2, $3, 9, $4, now(), now()),
				        ($5, $2, $6, 7, null, now(), now())`,
				[
					sid(KIND.item, 5000),
					sid(KIND.subscription, 1),
					sid(KIND.price, 10),
					at(1),
					sid(KIND.item, 5001),
					sid(KIND.price, 11),
				],
			);

			await q(
				`insert into invoices
				 (id, number, customer_id, status, subtotal, total, amount_due, currency, due_date, updated_at)
				 values ($1, 'INV-CAT-0001', $2, 'OPEN', 5000, 5000, 5000, 'KES', now() + interval '7 days', now())`,
				[sid(99, 1), bare(bob)],
			);
			for (const [n, discountN, customer, invoice, subscription, amount] of [
				[1, 1, ada, null, null, 500],
				[2, 1, bob, sid(99, 1), sid(KIND.subscription, 1), 1500],
				[3, 1, ada, null, null, 1000],
				[4, 2, ada, null, null, 250],
			] as const) {
				await q(
					`insert into discount_redemptions
					 (currency, id, discount_id, customer_id, invoice_id, subscription_id, discount_amount, created_at)
					 values ($8, $1, $2, $3, $4, $5, $6, $7)`,
					[
						sid(KIND.redemption, n),
						sid(KIND.discount, discountN),
						bare(customer),
						invoice,
						subscription,
						amount,
						at(n),
						n === 3 ? "JPY" : "KES",
					],
				);
			}

			ctx = {
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				paymentRegistry: MPESA_REGISTRY,
			};
		}, 180_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		describe("products.prices", () => {
			it("lists the product's prices newest first, archived included", async () => {
				const page = await read("products.prices", product(1));
				expect(page.total).toBe(4);
				expect(page.hasMore).toBe(false);
				expect(ids(page)).toEqual([price(4), price(3), price(2), price(1)]);
				expect(page.data[3]).toMatchObject({
					productId: product(1),
					productName: "Pro",
					unitAmount: 1000,
					currency: "KES",
					type: "ONE_TIME",
					active: true,
					archivedAt: null,
				});
				expect(page.data[1]?.archivedAt).toBe(at(3).toISOString());
			});

			it("sorts by amount and type in both directions", async () => {
				const asc = await read(
					"products.prices",
					product(1),
					"sort=amount&order=asc",
				);
				expect(ids(asc)).toEqual([price(4), price(1), price(2), price(3)]);
				const desc = await read(
					"products.prices",
					product(1),
					"sort=amount&order=desc",
				);
				expect(ids(desc)).toEqual([price(3), price(2), price(1), price(4)]);
				const byType = await read(
					"products.prices",
					product(1),
					"sort=type&order=desc",
				);
				expect(byType.data[0]?.id).toBe(price(4));
				const created = await read(
					"products.prices",
					product(1),
					"sort=created&order=asc",
				);
				expect(ids(created)).toEqual([price(1), price(2), price(3), price(4)]);
			});

			it("filters by status", async () => {
				const active = await read(
					"products.prices",
					product(1),
					"status=active",
				);
				expect(active.total).toBe(2);
				expect(ids(active)).toEqual([price(4), price(1)]);
				const inactive = await read(
					"products.prices",
					product(1),
					"status=inactive",
				);
				expect(ids(inactive)).toEqual([price(2)]);
				const archived = await read(
					"products.prices",
					product(1),
					"status=archived",
				);
				expect(archived.total).toBe(1);
				expect(ids(archived)).toEqual([price(3)]);
			});

			it("finds a price by id and returns nothing for other text", async () => {
				const hit = await read("products.prices", product(1), `q=${price(2)}`);
				expect(ids(hit)).toEqual([price(2)]);
				const miss = await read("products.prices", product(1), "q=nothing");
				expect(miss).toEqual({ data: [], hasMore: false, total: 0 });
			});
		});

		describe("meters.prices", () => {
			it("lists the prices billed on the meter", async () => {
				const page = await read("meters.prices", meter(1));
				expect(page.total).toBe(1);
				expect(page.data[0]).toMatchObject({
					id: price(4),
					type: "METERED",
					unitAmount: 500,
				});
			});

			it("sorts by amount and finds a price by id", async () => {
				const asc = await read(
					"meters.prices",
					meter(1),
					"sort=amount&order=asc",
				);
				expect(ids(asc)).toEqual([price(4)]);
				const hit = await read("meters.prices", meter(1), `q=${price(4)}`);
				expect(ids(hit)).toEqual([price(4)]);
				const miss = await read("meters.prices", meter(1), `q=${price(1)}`);
				expect(miss.total).toBe(0);
			});
		});

		describe("products.benefits", () => {
			it("lists live attached benefits newest first with counts", async () => {
				const page = await read("products.benefits", product(1));
				expect(page.total).toBe(2);
				expect(ids(page)).toEqual([benefit(2), benefit(1)]);
				expect(page.data[1]).toMatchObject({
					name: "Alpha",
					slug: "alpha",
					type: "CUSTOM",
					state: "active",
					productCount: 2,
					grantedCount: 1,
					revokedCount: 1,
				});
			});

			it("sorts by name in both directions", async () => {
				const asc = await read(
					"products.benefits",
					product(1),
					"sort=name&order=asc",
				);
				expect(ids(asc)).toEqual([benefit(1), benefit(2)]);
				const desc = await read(
					"products.benefits",
					product(1),
					"sort=name&order=desc",
				);
				expect(ids(desc)).toEqual([benefit(2), benefit(1)]);
				const created = await read(
					"products.benefits",
					product(1),
					"sort=created&order=asc",
				);
				expect(ids(created)).toEqual([benefit(1), benefit(2)]);
			});

			it("searches name, slug and id", async () => {
				expect(
					ids(await read("products.benefits", product(1), "q=ALPH")),
				).toEqual([benefit(1)]);
				expect(
					ids(await read("products.benefits", product(1), "q=pack")),
				).toEqual([benefit(2)]);
				expect(
					ids(await read("products.benefits", product(1), `q=${benefit(2)}`)),
				).toEqual([benefit(2)]);
			});

			it("returns an empty page for a product with no benefits", async () => {
				const page = await read("products.benefits", product(9));
				expect(page).toEqual({ data: [], hasMore: false, total: 0 });
			});
		});

		describe("benefits.products", () => {
			it("lists live attached products", async () => {
				const page = await read("benefits.products", benefit(1));
				expect(page.total).toBe(2);
				expect(page.data).toEqual([
					{
						id: product(2),
						name: "Team",
						active: true,
						createdAt: at(2).toISOString(),
					},
					{
						id: product(1),
						name: "Pro",
						active: true,
						createdAt: at(1).toISOString(),
					},
				]);
			});

			it("sorts by name, searches by text and id", async () => {
				const asc = await read(
					"benefits.products",
					benefit(1),
					"sort=name&order=asc",
				);
				expect(ids(asc)).toEqual([product(1), product(2)]);
				const desc = await read(
					"benefits.products",
					benefit(1),
					"sort=name&order=desc",
				);
				expect(ids(desc)).toEqual([product(2), product(1)]);
				expect(
					ids(await read("benefits.products", benefit(1), "q=TEA")),
				).toEqual([product(2)]);
				expect(
					ids(await read("benefits.products", benefit(1), `q=${product(1)}`)),
				).toEqual([product(1)]);
			});
		});

		describe("benefits.grants", () => {
			it("lists the benefit's grants newest first", async () => {
				const page = await read("benefits.grants", benefit(1));
				expect(page.total).toBe(3);
				expect(ids(page)).toEqual([grant(3), grant(2), grant(1)]);
				expect(page.data[2]).toMatchObject({
					status: "GRANTED",
					customerId: ada,
					customerName: "Ada Lovelace",
					grantedAt: at(10).toISOString(),
				});
			});

			it("sorts by granted date and status in both directions", async () => {
				const asc = await read(
					"benefits.grants",
					benefit(1),
					"sort=grantedAt&order=asc",
				);
				expect(ids(asc)).toEqual([grant(3), grant(1), grant(2)]);
				const desc = await read(
					"benefits.grants",
					benefit(1),
					"sort=grantedAt&order=desc",
				);
				expect(ids(desc)).toEqual([grant(2), grant(1), grant(3)]);
				const status = await read(
					"benefits.grants",
					benefit(1),
					"sort=status&order=asc",
				);
				expect(ids(status)).toEqual([grant(2), grant(1), grant(3)]);
			});

			it("filters by status and finds a grant by id", async () => {
				const granted = await read(
					"benefits.grants",
					benefit(1),
					"status=GRANTED",
				);
				expect(ids(granted)).toEqual([grant(1)]);
				const hit = await read("benefits.grants", benefit(1), `q=${grant(3)}`);
				expect(ids(hit)).toEqual([grant(3)]);
				const other = await read(
					"benefits.grants",
					benefit(1),
					`q=${grant(4)}`,
				);
				expect(other.total).toBe(0);
			});
		});

		describe("benefits.files", () => {
			it("lists the benefit's files newest first", async () => {
				const page = await read("benefits.files", benefit(1));
				expect(page.total).toBe(3);
				expect(page.data).toEqual([
					{
						id: `bfi_${sid(KIND.file, 3)}`,
						filename: "c.zip",
						size: 200,
						contentType: null,
						createdAt: at(3).toISOString(),
					},
					{
						id: `bfi_${sid(KIND.file, 2)}`,
						filename: "b.png",
						size: 100,
						contentType: "image/png",
						createdAt: at(2).toISOString(),
					},
					{
						id: `bfi_${sid(KIND.file, 1)}`,
						filename: "a.pdf",
						size: 300,
						contentType: "application/pdf",
						createdAt: at(1).toISOString(),
					},
				]);
			});

			it("sorts, searches by filename, content type and id", async () => {
				const bySize = await read(
					"benefits.files",
					benefit(1),
					"sort=size&order=asc",
				);
				expect(bySize.data.map((row) => row.filename)).toEqual([
					"b.png",
					"c.zip",
					"a.pdf",
				]);
				const byName = await read(
					"benefits.files",
					benefit(1),
					"sort=filename&order=desc",
				);
				expect(byName.data.map((row) => row.filename)).toEqual([
					"c.zip",
					"b.png",
					"a.pdf",
				]);
				const byType = await read(
					"benefits.files",
					benefit(1),
					"q=application/",
				);
				expect(byType.data.map((row) => row.filename)).toEqual(["a.pdf"]);
				const byFilename = await read("benefits.files", benefit(1), "q=PNG");
				expect(byFilename.data.map((row) => row.filename)).toEqual(["b.png"]);
				const byId = await read(
					"benefits.files",
					benefit(1),
					`q=bfi_${sid(KIND.file, 3)}`,
				);
				expect(byId.data.map((row) => row.filename)).toEqual(["c.zip"]);
			});
		});

		describe("benefit-grants.fulfillments", () => {
			it("lists the grant's fulfillments newest first", async () => {
				const page = await read("benefit-grants.fulfillments", grant(1));
				expect(page.total).toBe(3);
				expect(page.data.map((row) => row.status)).toEqual([
					"PENDING",
					"FAILED",
					"DELIVERED",
				]);
				expect(page.data[1]).toEqual({
					id: `bfl_${sid(KIND.fulfillment, 2)}`,
					provider: "GITHUB_REPOSITORY",
					status: "FAILED",
					attempts: 3,
					lastError: "timeout",
					externalRef: null,
					deliveredAt: null,
					createdAt: at(2).toISOString(),
					updatedAt: expect.any(String),
				});
				expect(page.data[2]?.deliveredAt).toBe(at(1).toISOString());
			});

			it("sorts by attempts and status, filters and searches", async () => {
				const attempts = await read(
					"benefit-grants.fulfillments",
					grant(1),
					"sort=attempts&order=desc",
				);
				expect(attempts.data.map((row) => row.attempts)).toEqual([3, 1, 0]);
				const asc = await read(
					"benefit-grants.fulfillments",
					grant(1),
					"sort=attempts&order=asc",
				);
				expect(asc.data.map((row) => row.attempts)).toEqual([0, 1, 3]);
				const failed = await read(
					"benefit-grants.fulfillments",
					grant(1),
					"status=FAILED",
				);
				expect(failed.total).toBe(1);
				expect(failed.data[0]?.provider).toBe("GITHUB_REPOSITORY");
				const text = await read(
					"benefit-grants.fulfillments",
					grant(1),
					"q=REF-C",
				);
				expect(text.data.map((row) => row.externalRef)).toEqual(["ref-ccc"]);
				const byId = await read(
					"benefit-grants.fulfillments",
					grant(1),
					`q=bfl_${sid(KIND.fulfillment, 1)}`,
				);
				expect(byId.data.map((row) => row.externalRef)).toEqual(["ref-aaa"]);
			});
		});

		describe("benefit-grants.license-keys", () => {
			it("lists display keys and never the sealed or raw key", async () => {
				const page = await read("benefit-grants.license-keys", grant(1));
				expect(page.total).toBe(3);
				expect(page.data.map((row) => row.displayKey)).toEqual([
					"sk_...3333",
					"sk_...wxyz",
					"sk_...1111",
				]);
				expect(page.data[2]).toEqual({
					id: `lk_${sid(KIND.key, 1)}`,
					displayKey: "sk_...1111",
					status: "GRANTED",
					expiresAt: null,
					createdAt: at(1).toISOString(),
				});
				const text = JSON.stringify(page);
				expect(text).not.toContain("SEALED-SECRET");
				expect(text).not.toContain("RAWKEY");
			});

			it("sorts by status, searches by display key and id", async () => {
				const asc = await read(
					"benefit-grants.license-keys",
					grant(1),
					"sort=status&order=asc",
				);
				expect(asc.data.map((row) => row.status)).toEqual([
					"GRANTED",
					"REVOKED",
					"DISABLED",
				]);
				const desc = await read(
					"benefit-grants.license-keys",
					grant(1),
					"sort=status&order=desc",
				);
				expect(desc.data.map((row) => row.status)).toEqual([
					"DISABLED",
					"REVOKED",
					"GRANTED",
				]);
				const text = await read(
					"benefit-grants.license-keys",
					grant(1),
					"q=WXYZ",
				);
				expect(text.data.map((row) => row.status)).toEqual(["REVOKED"]);
				const byId = await read(
					"benefit-grants.license-keys",
					grant(1),
					`q=lk_${sid(KIND.key, 3)}`,
				);
				expect(byId.data.map((row) => row.displayKey)).toEqual(["sk_...3333"]);
			});
		});

		describe("discounts.redemptions", () => {
			it("lists the discount's redemptions newest first with customer names", async () => {
				const page = await read("discounts.redemptions", discount(1));
				expect(page.total).toBe(3);
				expect(page.data.map((row) => row.discountAmount)).toEqual([
					1000, 1500, 500,
				]);
				expect(page.data[1]).toEqual({
					id: `dr_${sid(KIND.redemption, 2)}`,
					customerId: bob,
					customerName: "Bob Shaw",
					invoiceId: `in_${sid(99, 1)}`,
					subscriptionId: sub(1),
					discountAmount: 1500,
					currency: "KES",
					createdAt: at(2).toISOString(),
				});
				expect(page.data[0]).toMatchObject({
					customerId: ada,
					customerName: "Ada Lovelace",
					currency: "JPY",
					invoiceId: null,
					subscriptionId: null,
				});
			});

			it("sorts by currency and creation date without comparing unrelated amounts", async () => {
				const desc = await read(
					"discounts.redemptions",
					discount(1),
					"sort=currency&order=desc",
				);
				expect(desc.data.map((row) => row.currency)).toEqual([
					"KES",
					"KES",
					"JPY",
				]);
				const asc = await read(
					"discounts.redemptions",
					discount(1),
					"sort=currency&order=asc",
				);
				expect(asc.data.map((row) => row.currency)).toEqual([
					"JPY",
					"KES",
					"KES",
				]);
				const created = await read(
					"discounts.redemptions",
					discount(1),
					"sort=created&order=asc",
				);
				expect(created.data.map((row) => row.discountAmount)).toEqual([
					500, 1500, 1000,
				]);
			});

			it("finds a redemption by id and ignores free text", async () => {
				const hit = await read(
					"discounts.redemptions",
					discount(1),
					`q=dr_${sid(KIND.redemption, 2)}`,
				);
				expect(hit.data.map((row) => row.discountAmount)).toEqual([1500]);
				expect(
					(await read("discounts.redemptions", discount(1), "q=Ada")).total,
				).toBe(0);
			});
		});

		describe("meters.events", () => {
			const usage = (n: number): string => `uev_${sid(KIND.usage, n)}`;

			it("lists live events with the meter's event name newest first", async () => {
				const page = await read("meters.events", meter(1));
				expect(page.total).toBe(5);
				expect(ids(page)).toEqual([
					usage(5),
					usage(4),
					usage(3),
					usage(2),
					usage(1),
				]);
				expect(page.data[4]).toMatchObject({
					customerId: ada,
					customerName: "Ada Lovelace",
					externalCustomerId: "ada-ext",
					eventName: "api.call",
					idempotencyKey: "idem-1",
					status: "accepted",
					timestamp: at(10).toISOString(),
					createdAt: at(1).toISOString(),
					properties: { region: "ke" },
				});
			});

			it("sorts by timestamp and created in both directions", async () => {
				const asc = await read(
					"meters.events",
					meter(1),
					"sort=timestamp&order=asc",
				);
				expect(ids(asc)).toEqual([
					usage(1),
					usage(2),
					usage(3),
					usage(4),
					usage(5),
				]);
				const desc = await read(
					"meters.events",
					meter(1),
					"sort=timestamp&order=desc",
				);
				expect(ids(desc)).toEqual([
					usage(5),
					usage(4),
					usage(3),
					usage(2),
					usage(1),
				]);
				const created = await read(
					"meters.events",
					meter(1),
					"sort=created&order=asc",
				);
				expect(ids(created)).toEqual([
					usage(1),
					usage(2),
					usage(3),
					usage(4),
					usage(5),
				]);
			});

			it("searches customer reference, idempotency key and id", async () => {
				const byCustomer = await read(
					"meters.events",
					meter(1),
					"q=BOB-ext&sort=timestamp&order=asc",
				);
				expect(ids(byCustomer)).toEqual([usage(2), usage(4)]);
				const byKey = await read("meters.events", meter(1), "q=idem-3");
				expect(ids(byKey)).toEqual([usage(3)]);
				const byId = await read("meters.events", meter(1), `q=${usage(2)}`);
				expect(ids(byId)).toEqual([usage(2)]);
			});

			it("returns an empty page for an unknown meter", async () => {
				const page = await read("meters.events", meter(9));
				expect(page).toEqual({ data: [], hasMore: false, total: 0 });
			});
		});

		describe("prices.checkout-sessions", () => {
			it("lists sessions that bought the price with the line quantity", async () => {
				const page = await read("prices.checkout-sessions", price(1));
				expect(page.total).toBe(3);
				expect(page.data).toEqual([
					{
						id: session(3),
						customerId: ada,
						customerName: "Ada Lovelace",
						status: "EXPIRED",
						quantity: 5,
						createdAt: at(3).toISOString(),
					},
					{
						id: session(2),
						customerId: bob,
						customerName: "Bob Shaw",
						status: "COMPLETE",
						quantity: 1,
						createdAt: at(2).toISOString(),
					},
					{
						id: session(1),
						customerId: ada,
						customerName: "Ada Lovelace",
						status: "OPEN",
						quantity: 2,
						createdAt: at(1).toISOString(),
					},
				]);
			});

			it("sorts by created in both directions", async () => {
				const asc = await read(
					"prices.checkout-sessions",
					price(1),
					"sort=created&order=asc",
				);
				expect(ids(asc)).toEqual([session(1), session(2), session(3)]);
				const desc = await read(
					"prices.checkout-sessions",
					price(1),
					"sort=created&order=desc",
				);
				expect(ids(desc)).toEqual([session(3), session(2), session(1)]);
			});

			it("answers an id search with an empty page, not an error", async () => {
				const page = await read(
					"prices.checkout-sessions",
					price(1),
					`q=${session(2)}`,
				);
				expect(page).toEqual({ data: [], hasMore: false, total: 0 });
			});
		});

		describe("prices.subscriptions", () => {
			const PRICE = price(10);
			const subItem = (n: number): string => sub(n);

			it("counts live items only and keeps field semantics of the price detail", async () => {
				const page = await read("prices.subscriptions", PRICE, "limit=5");
				expect(page.total).toBe(SUBSCRIPTION_ITEMS);
				expect(ids(page)).toEqual([130, 129, 128, 127, 126].map(subItem));
				expect(page.data[0]).toEqual({
					id: sub(130),
					customerId: ada,
					customerName: "Ada Lovelace",
					status: "ACTIVE",
					quantity: (130 % 3) + 1,
					currentPeriodEnd: at(130 * 24 * 60).toISOString(),
					createdAt: at(130).toISOString(),
				});
				expect(page.data[1]?.customerId).toBe(bob);
			});

			it("pages 130 items with no gaps or duplicates", async () => {
				const first = await read(
					"prices.subscriptions",
					PRICE,
					"limit=100&offset=0",
				);
				expect(first.total).toBe(SUBSCRIPTION_ITEMS);
				expect(first.data).toHaveLength(100);
				expect(first.hasMore).toBe(true);
				const second = await read(
					"prices.subscriptions",
					PRICE,
					"limit=100&offset=100",
				);
				expect(second.total).toBe(SUBSCRIPTION_ITEMS);
				expect(second.data).toHaveLength(30);
				expect(second.hasMore).toBe(false);
				const all = [...ids(first), ...ids(second)];
				expect(new Set(all).size).toBe(SUBSCRIPTION_ITEMS);
				expect(all).toEqual(
					Array.from({ length: SUBSCRIPTION_ITEMS }, (_, index) =>
						subItem(SUBSCRIPTION_ITEMS - index),
					),
				);
				const beyond = await read(
					"prices.subscriptions",
					PRICE,
					"limit=100&offset=130",
				);
				expect(beyond).toEqual({
					data: [],
					hasMore: false,
					total: SUBSCRIPTION_ITEMS,
				});
			});

			it("sorts by created in both directions across pages", async () => {
				const asc = await read(
					"prices.subscriptions",
					PRICE,
					"sort=created&order=asc&limit=100&offset=100",
				);
				expect(ids(asc)).toEqual(
					Array.from({ length: 30 }, (_, index) => subItem(101 + index)),
				);
				const desc = await read(
					"prices.subscriptions",
					PRICE,
					"sort=created&order=desc&limit=3",
				);
				expect(ids(desc)).toEqual([130, 129, 128].map(subItem));
			});

			it("finds an item by id and ignores free text", async () => {
				const hit = await read(
					"prices.subscriptions",
					PRICE,
					`q=${sid(KIND.item, 7)}`,
				);
				expect(ids(hit)).toEqual([sub(7)]);
				expect((await read("prices.subscriptions", PRICE, "q=Ada")).total).toBe(
					0,
				);
			});

			it("lists nothing for a price nobody subscribed to", async () => {
				const page = await read("prices.subscriptions", price(1));
				expect(page).toEqual({ data: [], hasMore: false, total: 0 });
			});
		});

		describe("event relations", () => {
			const cases: Array<[RelatedKey, string]> = [
				["products.events", product(1)],
				["prices.events", price(1)],
				["benefits.events", benefit(1)],
				["benefit-grants.events", grant(1)],
				["discounts.events", discount(1)],
			];

			const typesOf = (page: { data: Array<object> }): Array<unknown> =>
				page.data.map((row) => ("type" in row ? row.type : undefined));

			it.each(cases)(
				"%s lists, sorts and searches the parent's events",
				async (key, parent) => {
					const page = await read(key, parent);
					expect(page.total).toBe(3);
					expect(typesOf(page)).toEqual([
						"x.updated",
						"x.updated",
						"x.created",
					]);
					const asc = await read(key, parent, "sort=created&order=asc");
					expect(typesOf(asc)).toEqual(["x.created", "x.updated", "x.updated"]);
					const updated = await read(key, parent, "q=updated");
					expect(updated.total).toBe(2);
				},
			);
		});
	},
);
