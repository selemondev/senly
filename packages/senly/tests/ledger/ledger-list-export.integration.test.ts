import { setDefaultTimeout } from "bun:test";

import { LedgerAccount } from "@senly/shared";
import { uuidv7 } from "uuidv7";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";
import * as z from "zod";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	exportLedgerEntries,
	listLedgerEntries,
	retrieveLedgerBalances,
} from "@/core/api/routes/ledger/index";
import type { PaymentRequestContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

type Seed = {
	id: string;
	account: string;
	createdAt: Date;
	description: string | null;
};

const ListBodySchema = z.object({
	data: z.array(
		z.object({
			id: z.string(),
			account: z.string(),
			created_at: z.number(),
			effective_at: z.number(),
		}),
	),
	has_more: z.boolean(),
});
type ListBody = z.infer<typeof ListBodySchema>;

const BalancesBodySchema = z.object({
	data: z.array(
		z.object({
			account: z.string(),
			currency: z.string(),
			debit: z.number(),
			credit: z.number(),
			net: z.number(),
		}),
	),
});

type ListQuery = {
	limit?: number;
	account?: string;
	created_gte?: number;
	created_lt?: number;
	starting_after?: string | undefined;
	ending_before?: string;
};

const BASE = Date.UTC(2026, 0, 1, 0, 0, 0);

describe.skipIf(skip !== null)(
	"ledger entry list and CSV export (real PostgreSQL)",
	() => {
		setDefaultTimeout(120_000);
		let kit: TestDatabase;
		let context: PaymentRequestContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			context = partialFake<PaymentRequestContext>({
				options: { version: "2026-11-26" },
				version: "2026-11-26",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "ledger-list-export-test",
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					logWarning: () => {},
					error: () => {},
				},
			});
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		}, 60_000);

		beforeEach(async () => {
			await kit.reset();
		}, 60_000);

		const seed = async (count: number, build: (index: number) => Seed) => {
			const seeds: Seed[] = [];
			for (let index = 0; index < count; index += 1) {
				seeds.push(build(index));
			}
			const chunk = 500;
			for (let start = 0; start < seeds.length; start += chunk) {
				const part = seeds.slice(start, start + chunk);
				await kit.pool.query(
					`insert into ledger_entries
						(currency, id, entry_group_id, account, direction, amount, source_type, source_id, description, created_at, provider)
					select 'KES', u.id, u.id, u.account::ledger_account, 'DEBIT', 100, 'test', u.id::text, u.description, u.created_at,
						case when u.account like 'PROVIDER_%' then 'DARAJA' end
					from unnest($1::uuid[], $2::text[], $3::text[], $4::timestamptz[])
						as u(id, account, description, created_at)`,
					[
						part.map((entry) => entry.id),
						part.map((entry) => entry.account),
						part.map((entry) => entry.description),
						part.map((entry) => entry.createdAt),
					],
				);
			}
			return seeds;
		};

		// SAFETY: createPaymentEndpoint returns a callable endpoint with this signature.
		const listRoute = listLedgerEntries(rateLimiters) as DirectEndpoint;
		// SAFETY: createPaymentEndpoint returns a callable endpoint with this signature.
		const exportRoute = exportLedgerEntries(rateLimiters) as DirectEndpoint;
		// SAFETY: createPaymentEndpoint returns a callable endpoint with this signature.
		const balancesRoute = retrieveLedgerBalances(
			rateLimiters,
		) as DirectEndpoint;

		const callRoute = async (
			route: DirectEndpoint,
			query: ListQuery,
			version: "2026-11-26" | "2026-12-27" = "2026-11-26",
		): Promise<Response> => {
			const response = await route({
				query,
				context: {
					...context,
					options: { ...context.options, version },
					version,
				},
				asResponse: true,
			});
			if (!(response instanceof Response)) {
				throw new TypeError("route did not return a Response");
			}
			return response;
		};

		const list = async (query: ListQuery): Promise<ListBody> =>
			ListBodySchema.parse(await (await callRoute(listRoute, query)).json());

		const exportCsv = async (query: ListQuery = {}) =>
			(await callRoute(exportRoute, query)).text();

		const publicId = (id: string) => `le_${id}`;

		const idsWhere = (
			seeded: Seed[],
			matches: (entry: Seed) => boolean,
			newestFirst = true,
		) => {
			const ids: string[] = [];
			for (const entry of seeded) {
				if (matches(entry)) ids.push(publicId(entry.id));
			}
			return newestFirst ? ids.reverse() : ids;
		};

		const entries25 = () =>
			seed(25, (index) => ({
				id: uuidv7(),
				account:
					index % 2 === 0
						? LedgerAccount.PROVIDER_CLEARING
						: LedgerAccount.REVENUE,
				createdAt: new Date(BASE + Math.floor(index / 5) * 86_400_000),
				description: null,
			}));

		test("pages of 10 over 25 entries show each entry once going forward and backward", async () => {
			const seeded = await entries25();
			const newestFirst = seeded.map((entry) => publicId(entry.id)).reverse();

			const forward: string[] = [];
			let cursor: string | undefined;
			const forwardPages: ListBody[] = [];
			for (let guard = 0; guard < 10; guard += 1) {
				const page = await list({
					limit: 10,
					starting_after: cursor,
				});
				forwardPages.push(page);
				forward.push(...page.data.map((entry) => entry.id));
				if (!page.has_more) break;
				cursor = page.data.at(-1)!.id;
			}
			expect(forwardPages.map((page) => page.data.length)).toEqual([10, 10, 5]);
			expect(forwardPages.map((page) => page.has_more)).toEqual([
				true,
				true,
				false,
			]);
			expect(forward).toEqual(newestFirst);

			const backward: string[][] = [forwardPages[2]!.data.map((e) => e.id)];
			let before = backward[0]![0]!;
			const backwardPages: ListBody[] = [];
			for (let guard = 0; guard < 10; guard += 1) {
				const page = await list({ limit: 10, ending_before: before });
				if (page.data.length === 0) break;
				backwardPages.push(page);
				backward.unshift(page.data.map((entry) => entry.id));
				before = page.data[0]!.id;
				if (!page.has_more) break;
			}
			expect(backwardPages.map((page) => page.data.length)).toEqual([10, 10]);
			expect(backwardPages.map((page) => page.has_more)).toEqual([true, false]);
			expect(backward.flat()).toEqual(newestFirst);
			expect(new Set(backward.flat()).size).toBe(25);
		});

		test("entries sharing one timestamp are neither dropped nor repeated at a page edge", async () => {
			const instant = new Date(BASE);
			const seeded = await seed(25, () => ({
				id: uuidv7(),
				account: LedgerAccount.REVENUE,
				createdAt: instant,
				description: null,
			}));
			const expected = seeded.map((entry) => publicId(entry.id)).reverse();

			for (const limit of [1, 3, 10]) {
				const seen: string[] = [];
				let cursor: string | undefined;
				for (let guard = 0; guard < 30; guard += 1) {
					const page = await list({
						limit,
						created_gte: BASE / 1000,
						starting_after: cursor,
					});
					seen.push(...page.data.map((entry) => entry.id));
					if (!page.has_more) break;
					cursor = page.data.at(-1)!.id;
				}
				expect(seen, `limit ${limit}`).toEqual(expected);
			}

			const backward: string[] = [];
			let before = expected[0]!;
			const oldestPage = await list({ limit: 25, ending_before: before });
			expect(oldestPage.data).toEqual([]);
			before = expected.at(-1)!;
			const reversed: string[] = [];
			for (let guard = 0; guard < 30; guard += 1) {
				const page = await list({ limit: 4, ending_before: before });
				if (page.data.length === 0) break;
				reversed.unshift(...page.data.map((entry) => entry.id));
				before = page.data[0]!.id;
				if (!page.has_more) break;
			}
			backward.push(...reversed);
			expect(backward).toEqual(expected.slice(0, -1));
		});

		test("account and date filters return only matching entries", async () => {
			const seeded = await entries25();
			const clearing = idsWhere(
				seeded,
				(entry) => entry.account === LedgerAccount.PROVIDER_CLEARING,
			);

			const byAccount = await list({
				limit: 100,
				account: "PROVIDER_CLEARING",
			});
			expect(byAccount.data.map((entry) => entry.id)).toEqual(clearing);
			expect(
				byAccount.data.every((entry) => entry.account === "PROVIDER_CLEARING"),
			).toBe(true);

			const dayTwo = (BASE + 86_400_000) / 1000;
			const dayFour = (BASE + 3 * 86_400_000) / 1000;
			const byDate = await list({
				limit: 100,
				created_gte: dayTwo,
				created_lt: dayFour,
			});
			const inRange = idsWhere(
				seeded,
				(entry) =>
					entry.createdAt.getTime() / 1000 >= dayTwo &&
					entry.createdAt.getTime() / 1000 < dayFour,
			);
			expect(inRange).toHaveLength(10);
			expect(byDate.data.map((entry) => entry.id)).toEqual(inRange);
			expect(
				byDate.data.every(
					(entry) => entry.created_at >= dayTwo && entry.created_at < dayFour,
				),
			).toBe(true);

			const both = await list({
				limit: 100,
				account: LedgerAccount.REVENUE,
				created_gte: dayTwo,
				created_lt: dayFour,
			});
			expect(both.data.map((entry) => entry.id)).toEqual(
				idsWhere(
					seeded,
					(entry) =>
						entry.account === LedgerAccount.REVENUE &&
						entry.createdAt.getTime() / 1000 >= dayTwo &&
						entry.createdAt.getTime() / 1000 < dayFour,
				),
			);
			expect(both.data.length).toBeGreaterThan(0);
		});

		test("starting_after together with ending_before is refused", async () => {
			const seeded = await entries25();
			const request = list({
				starting_after: publicId(seeded[10]!.id),
				ending_before: publicId(seeded[5]!.id),
			});
			await expect(request).rejects.toMatchObject({
				statusCode: 400,
				body: { code: "VALIDATION_ERROR" },
			});
		});

		test("a cursor outside the applied filter is refused", async () => {
			const seeded = await entries25();
			const revenueCursor = seeded.find(
				(entry) => entry.account === LedgerAccount.REVENUE,
			)!;
			await expect(
				list({
					account: "PROVIDER_CLEARING",
					starting_after: publicId(revenueCursor.id),
				}),
			).rejects.toMatchObject({ cause: { statusCode: 400 } });
		});

		test("an export of 2,500 entries has the header, 2,500 rows, oldest first, and a quoted comma", async () => {
			const commaIndex = 1000;
			const seeded = await seed(2500, (index) => ({
				id: uuidv7(),
				account: LedgerAccount.REVENUE,
				createdAt: new Date(BASE + Math.floor(index / 7) * 1000),
				description:
					index === commaIndex
						? 'Invoice 42, March "late" fee'
						: `Entry ${index}`,
			}));

			const csv = await exportCsv();
			const lines = csv.split("\r\n");
			expect(lines.at(-1)).toBe("");
			const rows = lines.slice(0, -1);
			expect(rows[0]).toBe(
				"id,created_at,entry_group_id,account,direction,amount,currency,source_type,source_id,transaction_id,description",
			);
			expect(rows).toHaveLength(2501);

			const ids = rows.slice(1).map((row) => row.split(",")[0]);
			expect(ids).toEqual(seeded.map((entry) => publicId(entry.id)));
			expect(new Set(ids).size).toBe(2500);

			const commaRow = rows[1 + commaIndex]!;
			expect(commaRow.endsWith(',"Invoice 42, March ""late"" fee"')).toBe(true);
			expect(rows[2]!.endsWith(",Entry 1")).toBe(true);
			expect(rows[1000]!.split(",")[0]).toBe(publicId(seeded[999]!.id));
			expect(rows[1001]!.split(",")[0]).toBe(publicId(seeded[1000]!.id));
			expect(rows[2001]!.split(",")[0]).toBe(publicId(seeded[2000]!.id));
		}, 120_000);

		test("an export honours the account and date filters", async () => {
			const seeded = await entries25();
			const dayOne = (BASE + 86_400_000) / 1000;
			const csv = await exportCsv({
				account: LedgerAccount.REVENUE,
				created_gte: dayOne,
			});
			const ids = csv
				.split("\r\n")
				.slice(1, -1)
				.map((row) => row.split(",")[0]);
			const expected = idsWhere(
				seeded,
				(entry) =>
					entry.account === LedgerAccount.REVENUE &&
					entry.createdAt.getTime() / 1000 >= dayOne,
				false,
			);
			expect(expected.length).toBeGreaterThan(0);
			expect(ids).toEqual(expected);
		});

		test("an export of an empty ledger is the header alone", async () => {
			const csv = await exportCsv();
			expect(csv.split("\r\n")).toHaveLength(2);
		});

		test("reports the unsupported currency on the old version and returns the complete ledger on the new version", async () => {
			await entries25();
			await kit.pool.query(
				`insert into ledger_entries
					(currency, id, entry_group_id, account, direction, amount, source_type, source_id)
				values
					('JPY', $1, $3, 'CUSTOMER_RECEIVABLE', 'DEBIT', 901, 'invoice', 'inv_jpy'),
					('JPY', $2, $3, 'REVENUE', 'CREDIT', 901, 'invoice', 'inv_jpy')`,
				[uuidv7(), uuidv7(), uuidv7()],
			);
			for (const route of [listRoute, balancesRoute, exportRoute]) {
				await expect(callRoute(route, {})).rejects.toMatchObject({
					cause: {
						errorCode: "LEDGER_CURRENCY_UNSUPPORTED",
						statusCode: 409,
						context: { currency: "JPY", api_version: "2026-11-26" },
					},
				});
			}
			const filtered = await exportCsv({ account: "PROVIDER_CLEARING" });
			expect(filtered).toContain(",KES,");
			expect(filtered).not.toContain(",JPY,");
			const csv = await (await callRoute(exportRoute, {}, "2026-12-27")).text();
			expect(csv).toContain(",CREDIT,901,JPY,");
			expect(csv).toContain(",DEBIT,100,KES,");
			const response = await callRoute(balancesRoute, {}, "2026-12-27");
			const { data } = BalancesBodySchema.parse(await response.json());
			expect(data).toContainEqual({
				currency: "JPY",
				account: "REVENUE",
				credit: 901,
				debit: 0,
				net: 901,
			});
			expect(data).toContainEqual({
				currency: "KES",
				account: "PROVIDER_CLEARING",
				credit: 0,
				debit: 1_300,
				net: -1_300,
			});
		});

		test("ledger balances on 2026-11-26 publish provider-neutral account names per currency", async () => {
			await entries25();
			const raw = await (await callRoute(balancesRoute, {})).json();
			expect(raw).not.toHaveProperty("currency");
			const body = BalancesBodySchema.parse(raw);
			expect(body.data.map((entry) => entry.account)).toEqual([
				"PROVIDER_CLEARING",
				"CUSTOMER_RECEIVABLE",
				"REVENUE",
				"DEFERRED_REVENUE",
				"REFUNDS_PAYABLE",
				"CREDITS_LIABILITY",
				"VAT_PAYABLE",
				"CUSTOMER_BALANCE",
				"PROVIDER_PAYOUT_FLOAT",
				"PAYOUTS_PAYABLE",
				"PROVIDER_FEES",
				"ROUNDING_DIFFERENCES",
			]);
			expect(body.data[0]).toEqual({
				account: "PROVIDER_CLEARING",
				currency: "KES",
				debit: 1_300,
				credit: 0,
				net: -1_300,
			});
		});
	},
);
