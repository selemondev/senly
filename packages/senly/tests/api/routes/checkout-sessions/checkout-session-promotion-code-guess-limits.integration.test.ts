import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Currency, Price, Product } from "@senly/shared";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createSenly } from "@/core/init";
import { resetRedis } from "@/core/redis";
import { tunnelEventsToken } from "@/core/security";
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
const BASE_URL = "http://localhost:3000";
const SECRET =
	"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a";
const ENV_OVERRIDES: Record<string, string> = {
	NODE_ENV: "development",
	SENLY_WEBHOOK_SECRET: SECRET,
	DARAJA_CONSUMER_KEY: "test-consumer-key",
	DARAJA_CONSUMER_SECRET: "test-consumer-secret",
	DARAJA_BUSINESS_SHORT_CODE: "174379",
	DARAJA_PASS_KEY: "test-pass-key",
};
const PRICE = 150_000;
const VALID_CODE = "SAVE10";
const IP_LIMIT = 15;
const LINK_LIMIT = 50;

type Link = { id: string; token: string };
type Visit = { id: string; public_token: string };
type Answer = {
	status: number;
	code: string | null;
	retryAfter: string | null;
	context: Record<string, unknown> | null;
};
type Sent<T> = { status: number; json: T; headers: Headers };

describe.skipIf(unavailable !== null)(
	"promotion code guesses across checkout sessions (real PostgreSQL + Redis)",
	() => {
		let database: TestDatabase;
		let redis: TestRedis;
		let client: Redis;
		let senly: Payment<SenlyOptions>;
		let price: { id: string };
		let addressSeq = 0;
		let visitSeq = 0;
		const savedEnv: Record<string, string | undefined> = {};

		const send = async <T>(
			method: string,
			path: string,
			body?: unknown,
			headers: Record<string, string> = {},
		): Promise<Sent<T>> => {
			const response = await senly.handler(
				new Request(`${BASE_URL}/api/billing${path}`, {
					method,
					headers: {
						"content-type": "application/json",
						"idempotency-key": crypto.randomUUID(),
						authorization: `Bearer ${tunnelEventsToken(SECRET)}`,
						...headers,
					},
					...(body !== undefined && { body: JSON.stringify(body) }),
				}),
			);
			const text = await response.text();
			// SAFETY: callers name the response shape of the route they call.
			const json = (text ? JSON.parse(text) : null) as T;
			return { status: response.status, json, headers: response.headers };
		};

		const created = async <T>(path: string, body: unknown): Promise<T> => {
			const result = await send<T>("POST", path, body);
			expect(
				[200, 201],
				`${path}: ${result.status} ${JSON.stringify(result.json)}`,
			).toContain(result.status);
			return result.json;
		};

		beforeAll(async () => {
			for (const [key, value] of Object.entries(ENV_OVERRIDES)) {
				savedEnv[key] = process.env[key];
				process.env[key] = value;
			}
			database = await createTestDatabase();
			redis = await createTestRedis();
			client = new Redis({
				host: redis.host,
				port: redis.port,
				lazyConnect: true,
				maxRetriesPerRequest: null,
			});
			await client.connect();
			resetRedis();
			senly = createSenly<SenlyOptions>({
				appName: "promotion-code-guess-limits",
				baseURL: BASE_URL,
				version: DEFAULT_VERSION,
				database: () => database.adapter,
				redis: ioRedisAdapter({ client }),
				trustedIpHeaders: ["cf-connecting-ip"],
			});
			await senly.$context;

			const product = await created<{ id: string }>("/products", {
				name: "Kiondo basket",
				type: Product.SERVICE,
			});
			price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: PRICE,
				currency: Currency.KES,
				type: Price.ONE_TIME,
			});
			await created("/discounts", {
				code: VALID_CODE,
				type: "PERCENTAGE",
				percent_off: 10,
				minimum_amount: 0,
				maximum_discount_amount: 0,
				applies_to_all_products: true,
				applies_to_all_prices: true,
			});
		}, 120_000);

		afterAll(async () => {
			const queues = await senly?.$queues;
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			resetRedis();
			client?.disconnect();
			await redis?.teardown();
			await database?.teardown();
			for (const [key, value] of Object.entries(savedEnv)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}, 120_000);

		const nextAddress = () => {
			addressSeq += 1;
			return `203.0.113.${addressSeq}`;
		};

		const openLink = () =>
			created<Link>("/payment_links", {
				line_items: [{ price_id: price.id, quantity: 1 }],
				success_url: "/thanks",
				cancel_url: "/cancel",
				checkout: { base_url: "https://shop.example.co.ke" },
				allow_promotion_codes: true,
			});

		const visit = async (link: Link, address: string): Promise<Visit> => {
			visitSeq += 1;
			const result = await send<Visit>(
				"POST",
				`/payment_links/public/${link.token}/sessions`,
				{
					email: `buyer-${visitSeq}@example.co.ke`,
					name: "Wanjiru Kamau",
				},
				{ "cf-connecting-ip": address },
			);
			expect(result.status, JSON.stringify(result.json)).toBe(201);
			return result.json;
		};

		const visitMany = async (
			link: Link,
			count: number,
			address: string,
		): Promise<Visit[]> => {
			const sessions: Visit[] = [];
			for (let index = 0; index < count; index += 1) {
				sessions.push(await visit(link, address));
			}
			return sessions;
		};

		const applyCode = async (
			session: Visit,
			code: string,
			headers: Record<string, string>,
		): Promise<Answer> => {
			const result = await send<{
				error?: { code: string; context?: Record<string, unknown> };
			}>(
				"POST",
				`/checkout/sessions/public/${session.public_token}/discount`,
				{ code },
				headers,
			);
			return {
				status: result.status,
				code: result.json?.error?.code ?? null,
				retryAfter: result.headers.get("retry-after"),
				context: result.json?.error?.context ?? null,
			};
		};

		const guess = (attempt: number) =>
			`WRONG${attempt}${crypto.randomUUID().slice(0, 4).toUpperCase()}`;

		const amountDiscount = async (session: Visit) =>
			(
				await send<{ amount_discount: number }>(
					"GET",
					`/checkout/sessions/public/${session.public_token}`,
				)
			).json.amount_discount;

		const statusRun = (failed: number, refused: number) => [
			...Array.from({ length: failed }, () => 422),
			...Array.from({ length: refused }, () => 429),
		];

		it("answers 429 with Retry-After once one IP has failed 15 codes across 4 sessions", async () => {
			const address = nextAddress();
			const sessions = await visitMany(await openLink(), 4, address);

			const answers: Answer[] = [];
			for (let attempt = 0; attempt < 20; attempt += 1) {
				answers.push(
					await applyCode(sessions[attempt % 4]!, guess(attempt), {
						"cf-connecting-ip": address,
					}),
				);
			}

			expect(answers.map((answer) => answer.status)).toEqual(
				statusRun(IP_LIMIT, 5),
			);
			const refused = answers[IP_LIMIT]!;
			expect({
				code: refused.code,
				limit: refused.context?.limit,
				category: refused.context?.category,
				retryAfter: refused.context?.retry_after,
			}).toEqual({
				code: "RATE_LIMIT_EXCEEDED",
				limit: IP_LIMIT,
				category: "promotion_code",
				retryAfter: Number(refused.retryAfter),
			});
			expect(Number(refused.retryAfter)).toBeGreaterThan(0);
			expect(Number(refused.retryAfter)).toBeLessThanOrEqual(601);
		}, 120_000);

		it("keeps one IP's count when each attempt carries a different X-Forwarded-For that is not a trusted header", async () => {
			const address = nextAddress();
			const sessions = await visitMany(await openLink(), 4, address);

			const statuses: number[] = [];
			for (let attempt = 0; attempt < 20; attempt += 1) {
				const answer = await applyCode(sessions[attempt % 4]!, guess(attempt), {
					"cf-connecting-ip": address,
					"x-forwarded-for": `198.51.100.${attempt + 1}`,
				});
				statuses.push(answer.status);
			}

			expect(statuses).toEqual(statusRun(IP_LIMIT, 5));
		}, 120_000);

		it("refuses every session of a payment link, including one opened later, once 50 codes failed on it from 5 IPs", async () => {
			const link = await openLink();
			const sessions = await visitMany(link, 8, nextAddress());
			const otherLinkSession = await visit(await openLink(), nextAddress());

			const statuses: number[] = [];
			let address = "";
			for (let attempt = 0; attempt < LINK_LIMIT; attempt += 1) {
				if (attempt % 10 === 0) address = nextAddress();
				const answer = await applyCode(sessions[attempt % 8]!, guess(attempt), {
					"cf-connecting-ip": address,
				});
				statuses.push(answer.status);
			}
			const later = await visit(link, nextAddress());
			const afterLimit: Answer[] = [];
			for (const session of [...sessions, later]) {
				afterLimit.push(
					await applyCode(session, guess(0), {
						"cf-connecting-ip": nextAddress(),
					}),
				);
			}
			const elsewhere = await applyCode(otherLinkSession, guess(0), {
				"cf-connecting-ip": nextAddress(),
			});

			expect(statuses).toEqual(statusRun(LINK_LIMIT, 0));
			expect(afterLimit.map((answer) => [answer.status, answer.code])).toEqual(
				Array.from({ length: 9 }, () => [429, "RATE_LIMIT_EXCEEDED"]),
			);
			expect(afterLimit[0]?.context?.limit).toBe(LINK_LIMIT);
			expect(elsewhere.status).toBe(422);
		}, 120_000);

		it("stops 30 wrong codes from one IP on 3 sessions of a KES 1,500 payment link, and SAVE10 is not applied after the limit", async () => {
			const address = nextAddress();
			const link = await openLink();
			const sessions = await visitMany(link, 3, address);
			const from = { "cf-connecting-ip": address };

			const statuses: number[] = [];
			for (let attempt = 0; attempt < 30; attempt += 1) {
				statuses.push(
					(await applyCode(sessions[attempt % 3]!, guess(attempt), from))
						.status,
				);
			}
			const fresh = await visit(link, address);
			const save10 = await applyCode(fresh, VALID_CODE, from);

			expect({
				statuses,
				save10: [save10.status, save10.code],
				amountDiscount: await amountDiscount(fresh),
			}).toEqual({
				statuses: statusRun(IP_LIMIT, 30 - IP_LIMIT),
				save10: [429, "RATE_LIMIT_EXCEEDED"],
				amountDiscount: 0,
			});
		}, 120_000);

		it("never counts a valid code: 21 applies of SAVE10 from one IP across 3 sessions all succeed and a wrong code still gets 422", async () => {
			const address = nextAddress();
			const sessions = await visitMany(await openLink(), 3, address);
			const from = { "cf-connecting-ip": address };

			const statuses: number[] = [];
			for (let attempt = 0; attempt < 21; attempt += 1) {
				statuses.push(
					(await applyCode(sessions[attempt % 3]!, VALID_CODE, from)).status,
				);
			}
			const wrong = await applyCode(sessions[0]!, guess(0), from);

			expect(statuses).toEqual(Array.from({ length: 21 }, () => 200));
			expect(await amountDiscount(sessions[0]!)).toBe(PRICE / 10);
			expect(wrong.status).toBe(422);
		}, 120_000);

		it("frees exactly the slots of 7 valid codes sent alongside 7 wrong ones, then admits only 8 of 40 simultaneous wrong codes from that IP", async () => {
			const address = nextAddress();
			const sessions = await visitMany(await openLink(), 10, address);
			const from = { "cf-connecting-ip": address };
			const countStatuses = (answers: Answer[]) => {
				const counts: Record<number, number> = {};
				for (const { status } of answers)
					counts[status] = (counts[status] ?? 0) + 1;
				return counts;
			};

			const [valid, wrong] = await Promise.all([
				Promise.all(
					sessions
						.slice(0, 7)
						.map((session) => applyCode(session, VALID_CODE, from)),
				),
				Promise.all(
					sessions
						.slice(0, 7)
						.map((session, attempt) =>
							applyCode(session, guess(attempt), from),
						),
				),
			]);
			const burst = await Promise.all(
				Array.from({ length: 40 }, (_, attempt) =>
					applyCode(sessions[attempt % 10]!, guess(100 + attempt), from),
				),
			);

			expect({
				valid: countStatuses(valid),
				wrong: countStatuses(wrong),
				burst: countStatuses(burst),
			}).toEqual({
				valid: { 200: 7 },
				wrong: { 422: 7 },
				burst: { 422: IP_LIMIT - 7, 429: 40 - (IP_LIMIT - 7) },
			});
		}, 120_000);
	},
);
