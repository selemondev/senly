import { Currency, Price, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { realClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const unavailable = testClockUnavailable();
const PRICE = 150_000;

type Resource = { id: string };
type Link = Resource & { token: string };
type Visit = { id: string; public_token: string; error?: { code: string } };

describe.skipIf(unavailable !== null)(
	"payment link limits and end time (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;
		let price: Resource;
		let seq = 0;

		beforeAll(async () => {
			app = await createTestClockApp();
			const product = await created<Resource>("/products", {
				name: "Pro",
				type: Product.SERVICE,
			});
			price = await created<Resource>("/prices", {
				product_id: product.id,
				unit_amount: PRICE,
				currency: Currency.KES,
				type: Price.ONE_TIME,
			});
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		// STRUCTURAL: body is serialized with JSON.stringify for any route payload.
		async function created<T>(path: string, body: unknown): Promise<T> {
			const result = await app.request<T>("POST", path, body);
			expect(
				[200, 201],
				`${path}: ${result.status} ${JSON.stringify(result.json)}`,
			).toContain(result.status);
			return result.json;
		}

		const openLink = (extra: { purchase_limit?: number; ends_at?: number }) =>
			created<Link>("/payment_links", {
				line_items: [{ price_id: price.id, quantity: 1 }],
				success_url: "/thanks",
				cancel_url: "/cancel",
				checkout: { base_url: "https://shop.example.co.ke" },
				...extra,
			});

		const visit = (token: string) => {
			seq += 1;
			return app.request<Visit>(
				"POST",
				`/payment_links/public/${token}/sessions`,
				{
					email: `visitor-${seq}-${crypto.randomUUID().slice(0, 8)}@example.co.ke`,
					name: "Wanjiru Kamau",
				},
			);
		};

		const sessionsOf = async (link: Link) =>
			Number(
				(
					await app.database.pool.query<{ n: string }>(
						"select count(*) as n from checkout_sessions where payment_link_id = $1",
						[stripPrefix(link.id)],
					)
				).rows[0]?.n,
			);

		it("opens exactly 5 sessions for 20 simultaneous visits to a link limited to 5 purchases and answers the other 15 with 409 PAYMENT_LINK_SOLD_OUT", async () => {
			const link = await openLink({ purchase_limit: 5 });

			const visits = await Promise.all(
				Array.from({ length: 20 }, () => visit(link.token)),
			);

			const opened = visits.filter((result) => result.status === 201);
			const refused = visits.filter((result) => result.status !== 201);
			expect(opened).toHaveLength(5);
			expect(
				refused.map((result) => [result.status, result.json.error?.code]),
			).toEqual(
				Array.from({ length: 15 }, () => [409, "PAYMENT_LINK_SOLD_OUT"]),
			);
			expect(await sessionsOf(link)).toBe(5);
		}, 120_000);

		it("accepts a visit 1 ms before the link's end time and refuses it at the end time with 409 PAYMENT_LINK_ENDED", async () => {
			const endsAt = Math.floor(Date.now() / 1000) + 600;
			const link = await openLink({ ends_at: endsAt });
			const spy = vi.spyOn(realClock, "now");

			spy.mockImplementation(() => new Date(endsAt * 1000 - 1));
			const before = await visit(link.token);
			spy.mockImplementation(() => new Date(endsAt * 1000));
			const atEnd = await visit(link.token);
			spy.mockRestore();

			expect([before.status, before.json.error?.code]).toEqual([
				201,
				undefined,
			]);
			expect([atEnd.status, atEnd.json.error?.code]).toEqual([
				409,
				"PAYMENT_LINK_ENDED",
			]);
			expect(await sessionsOf(link)).toBe(1);
		}, 120_000);

		it("refuses a second visitor while the only allowed session is open and accepts one after it expires", async () => {
			const link = await openLink({ purchase_limit: 1 });

			const first = await visit(link.token);
			expect(first.status, JSON.stringify(first.json)).toBe(201);
			const whileOpen = await visit(link.token);
			expect([whileOpen.status, whileOpen.json.error?.code]).toEqual([
				409,
				"PAYMENT_LINK_SOLD_OUT",
			]);

			const expired = await app.request(
				"POST",
				`/checkout/sessions/${first.json.id}/expire`,
			);
			expect(expired.status, JSON.stringify(expired.json)).toBe(200);
			const afterExpiry = await visit(link.token);
			expect(afterExpiry.status, JSON.stringify(afterExpiry.json)).toBe(201);
			expect(await sessionsOf(link)).toBe(2);
		}, 120_000);

		it("reclaims abandoned slots left by older sessions but keeps a slot during payment", async () => {
			const link = await openLink({ purchase_limit: 2 });
			const pastDeadline = (id: string) =>
				app.database.pool.query(
					"update checkout_sessions set expires_at = now() - interval '1 minute' where id = $1",
					[stripPrefix(id)],
				);
			for (let slot = 0; slot < 2; slot++) {
				const abandoned = await visit(link.token);
				expect(abandoned.status, JSON.stringify(abandoned.json)).toBe(201);
				await pastDeadline(abandoned.json.id);
			}
			await app.database.pool.query(
				"update payment_links set purchase_limit = 1 where id = $1",
				[stripPrefix(link.id)],
			);
			const active = await visit(link.token);
			expect(active.status, JSON.stringify(active.json)).toBe(201);
			const payment = await app.request(
				"POST",
				`/checkout/sessions/public/${active.json.public_token}/pay`,
				{ phone_number: "254708000003" },
			);
			expect(payment.status, JSON.stringify(payment.json)).toBe(202);
			await pastDeadline(active.json.id);
			const next = await visit(link.token);

			expect([next.status, next.json.error?.code]).toEqual([
				409,
				"PAYMENT_LINK_SOLD_OUT",
			]);
			const sessions = await app.database.pool.query<{ status: string }>(
				"select status from checkout_sessions where payment_link_id = $1 order by created_at",
				[stripPrefix(link.id)],
			);
			expect(sessions.rows.map((session) => session.status)).toEqual([
				"EXPIRED",
				"EXPIRED",
				"OPEN",
			]);
		}, 120_000);

		it("creates two customers for two purchases with the same email, and the second cannot use the first customer's balance or payment method", async () => {
			const link = await openLink({});
			const email = `same-${crypto.randomUUID().slice(0, 8)}@example.co.ke`;
			const open = () =>
				app.request<Visit & { customer_id: string }>(
					"POST",
					`/payment_links/public/${link.token}/sessions`,
					{ email, name: "Wanjiru Kamau" },
				);
			const first = await open();
			expect(first.status, JSON.stringify(first.json)).toBe(201);
			const firstSession = await app.request<{ customer_id: string }>(
				"GET",
				`/checkout/sessions/${first.json.id}`,
			);
			const firstCustomer = firstSession.json.customer_id;
			await created(`/customers/${firstCustomer}/balance_transactions`, {
				amount: 4_000,
				currency: Currency.KES,
				description: "Goodwill credit",
			});
			const method = await created<Resource>("/payment_methods", {
				customer_id: firstCustomer,
				phone_number: "+254714990001",
			});

			const second = await open();
			expect(second.status, JSON.stringify(second.json)).toBe(201);
			const secondSession = await app.request<{ customer_id: string }>(
				"GET",
				`/checkout/sessions/${second.json.id}`,
			);
			const secondCustomer = secondSession.json.customer_id;
			expect(secondCustomer).not.toBe(firstCustomer);

			const holders = await app.request<{ data: Resource[] }>(
				"GET",
				`/customers?email=${encodeURIComponent(email)}`,
			);
			expect(
				holders.json.data.map((customer) => customer.id).toSorted(),
			).toEqual([firstCustomer, secondCustomer].toSorted());
			const balances = await Promise.all(
				[firstCustomer, secondCustomer].map(
					async (id) =>
						(
							await app.request<{ balances: Record<string, number> }>(
								"GET",
								`/customers/${id}`,
							)
						).json.balances,
				),
			);
			expect(balances).toEqual([{ [Currency.KES]: 4_000 }, {}]);
			const methods = await app.request<{
				data: { id: string; customer_id: string | null }[];
			}>("GET", `/payment_methods?customer_id=${secondCustomer}`);
			expect(methods.json.data.map((entry) => entry.id)).not.toContain(
				method.id,
			);
			expect(methods.json.data).toEqual([]);
		}, 120_000);
	},
);
