import {
	CollectionMethod,
	Currency,
	Price,
	Product,
	SubscriptionStatus,
} from "@senly/shared";
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

const ZONES = [
	{ zone: "UTC", julyOffsetMinutes: 0 },
	{ zone: "America/New_York", julyOffsetMinutes: 240 },
] as const;

type Interval = "DAY" | "WEEK" | "MONTH" | "YEAR";

describe.skipIf(skip !== null)(
	"subscription billing periods (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		const originalZone = process.env.TZ;

		beforeAll(async () => {
			kit = await createTestDatabase();
		}, 120_000);

		afterAll(async () => {
			process.env.TZ = originalZone;
			await kit?.teardown();
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		let seq = 0;
		const seedSubscription = async (input: {
			at: string;
			interval: Interval;
			count?: number;
			trialDays?: number;
		}) => {
			vi.useFakeTimers({ toFake: ["Date"] });
			vi.setSystemTime(new Date(input.at));
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `period-${seq}-${Math.random()}@example.com`,
				first_name: "Achieng",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Period plan ${seq}-${Math.random()}`,
					type: Product.SERVICE,
				}),
			);
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: 10_000,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: input.interval,
					billing_interval_count: input.count ?? 1,
					trial_period_days: input.trialDays,
				}),
			);
			return kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
		};

		const iso = (unixSeconds: number) =>
			new Date(unixSeconds * 1000).toISOString();

		const advanceEnds = async (
			subscriptionId: string,
			times: number,
			options?: Parameters<
				TestDatabase["internalAdapter"]["advanceSubscriptionPeriod"]
			>[1],
		) => {
			const ends: string[] = [];
			for (let i = 0; i < times; i += 1) {
				const period = await kit.internalAdapter.advanceSubscriptionPeriod(
					subscriptionId,
					i === 0 ? options : undefined,
				);
				if (!period) throw new Error("the period did not advance");
				ends.push(iso(period.current_period_end));
			}
			return ends;
		};

		describe.each(ZONES)("with TZ=$zone", ({ zone, julyOffsetMinutes }) => {
			beforeAll(() => {
				process.env.TZ = zone;
				expect(
					new Date(Date.UTC(2025, 6, 1)).getTimezoneOffset(),
					`TZ=${zone} must be in effect`,
				).toBe(julyOffsetMinutes);
			});

			test("monthly period starting Jan 31 renews to the last day of each shorter month", async () => {
				const subscription = await seedSubscription({
					at: "2025-01-31T00:00:00.000Z",
					interval: "MONTH",
				});

				expect(iso(subscription.current_period_end)).toBe(
					"2025-02-28T00:00:00.000Z",
				);
				expect(await advanceEnds(subscription.id, 3)).toEqual([
					"2025-03-31T00:00:00.000Z",
					"2025-04-30T00:00:00.000Z",
					"2025-05-31T00:00:00.000Z",
				]);
			});

			test("yearly period anchored on Feb 29 renews to Feb 28 and returns to Feb 29 in leap years", async () => {
				const subscription = await seedSubscription({
					at: "2028-02-29T00:00:00.000Z",
					interval: "YEAR",
				});

				expect(iso(subscription.current_period_end)).toBe(
					"2029-02-28T00:00:00.000Z",
				);
				expect(await advanceEnds(subscription.id, 3)).toEqual([
					"2030-02-28T00:00:00.000Z",
					"2031-02-28T00:00:00.000Z",
					"2032-02-29T00:00:00.000Z",
				]);
			});

			test("monthly period advance keeps the UTC hour across DST changes", async () => {
				const spring = await seedSubscription({
					at: "2025-03-01T12:00:00.000Z",
					interval: "MONTH",
				});
				expect(iso(spring.current_period_end)).toBe("2025-04-01T12:00:00.000Z");
				expect(await advanceEnds(spring.id, 1)).toEqual([
					"2025-05-01T12:00:00.000Z",
				]);

				const autumn = await seedSubscription({
					at: "2025-10-15T12:00:00.000Z",
					interval: "MONTH",
				});
				expect(iso(autumn.current_period_end)).toBe("2025-11-15T12:00:00.000Z");
			});

			test("daily and weekly periods keep the UTC hour across DST changes", async () => {
				const daily = await seedSubscription({
					at: "2025-03-08T12:00:00.000Z",
					interval: "DAY",
				});
				expect(iso(daily.current_period_end)).toBe("2025-03-09T12:00:00.000Z");
				expect(await advanceEnds(daily.id, 1)).toEqual([
					"2025-03-10T12:00:00.000Z",
				]);

				const weekly = await seedSubscription({
					at: "2025-11-01T12:00:00.000Z",
					interval: "WEEK",
				});
				expect(iso(weekly.current_period_end)).toBe("2025-11-08T12:00:00.000Z");
			});

			test("a two-month period anchored on Dec 31 returns to the 31st after two clamped months", async () => {
				const subscription = await seedSubscription({
					at: "2024-12-31T00:00:00.000Z",
					interval: "MONTH",
					count: 2,
				});

				expect(iso(subscription.current_period_end)).toBe(
					"2025-02-28T00:00:00.000Z",
				);
				expect(await advanceEnds(subscription.id, 3)).toEqual([
					"2025-04-30T00:00:00.000Z",
					"2025-06-30T00:00:00.000Z",
					"2025-08-31T00:00:00.000Z",
				]);
			});

			test("a trial ending Jan 31 anchors later periods on the 31st", async () => {
				const subscription = await seedSubscription({
					at: "2025-01-24T00:00:00.000Z",
					interval: "MONTH",
					trialDays: 7,
				});

				expect(iso(subscription.current_period_end)).toBe(
					"2025-01-31T00:00:00.000Z",
				);
				expect(
					await advanceEnds(subscription.id, 3, {
						expectedStatuses: [SubscriptionStatus.TRIALING],
						newStatus: SubscriptionStatus.ACTIVE,
					}),
				).toEqual([
					"2025-02-28T00:00:00.000Z",
					"2025-03-31T00:00:00.000Z",
					"2025-04-30T00:00:00.000Z",
				]);
			});

			test("a resume after period end anchors the restarted period on the resume day", async () => {
				const subscription = await seedSubscription({
					at: "2025-04-10T00:00:00.000Z",
					interval: "MONTH",
				});
				await kit.internalAdapter.pauseSubscription(subscription.id);

				vi.setSystemTime(new Date("2025-05-31T00:00:00.000Z"));
				const resumed = await kit.internalAdapter.resumeSubscription(
					subscription.id,
				);

				expect(resumed && iso(resumed.subscription.current_period_end)).toBe(
					"2025-06-30T00:00:00.000Z",
				);
				expect(await advanceEnds(subscription.id, 2)).toEqual([
					"2025-07-31T00:00:00.000Z",
					"2025-08-31T00:00:00.000Z",
				]);
			});

			test("a subscription without a stored anchor keeps its current period end's day", async () => {
				const subscription = await seedSubscription({
					at: "2025-01-15T00:00:00.000Z",
					interval: "MONTH",
				});
				await kit.pool.query(
					`update subscriptions
					set billing_cycle_anchor = null,
						current_period_start = '2024-12-31T00:00:00Z',
						current_period_end = '2025-01-31T00:00:00Z'
					where id = $1`,
					[stripPrefix(subscription.id)],
				);

				expect(await advanceEnds(subscription.id, 2)).toEqual([
					"2025-02-28T00:00:00.000Z",
					"2025-03-31T00:00:00.000Z",
				]);
			});
		});
	},
);
