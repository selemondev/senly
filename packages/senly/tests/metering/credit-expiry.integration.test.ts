import {
	BenefitType,
	CollectionMethod,
	Currency,
	EventsEnum,
	Model,
	PaymentIntentStatus,
	Price,
	Product,
	SubscriptionStatus,
	UsageAggregation,
} from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { buildCustomerState } from "@/core/benefits/customer-state";
import { grantBenefitsForPurchase } from "@/core/benefits/grant-service";
import { runWithTransaction } from "@/core/context";
import { stripPrefix } from "@/core/db/utils";
import { postLedgerGroup } from "@/core/ledger/ledger-writer";
import { paymentCapturedPosting } from "@/core/ledger/postings";
import { expireDueMeterCredits } from "@/core/queue/workers/meter-credits";
import {
	meterCreateSchema,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { KES_MPESA } from "@/test-support/ledger-network";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const AMOUNT = 10_000;
const HOUR_MS = 3_600_000;

type Adjustment = { amount: number; reason: string };
type CreditsPackProperties = {
	meter_slug: string;
	units: number;
	expires_days?: number;
};

describe.skipIf(skip !== null)("meter credit expiry (real PostgreSQL)", () => {
	let kit: TestDatabase;
	let context: PaymentContext;
	let seq = 0;
	const cursor = new Map<string, unknown>();

	beforeAll(async () => {
		kit = await createTestDatabase();
		context = partialFake<PaymentContext>({
			options: {
				version: DEFAULT_VERSION,
				redis: {
					get: async (key: string) => cursor.get(key) ?? null,
					set: async <T>(key: string, value: T) => {
						cursor.set(key, value);
					},
					del: async (key: string) => {
						cursor.delete(key);
					},
				},
			},
			version: DEFAULT_VERSION,
			appName: "test",
			baseURL: "https://merchant.example.com",
			tunnelURL: "",
			adapter: kit.adapter,
			internalAdapter: kit.internalAdapter,
			runtimeEvents: { emit: <T>(value: T) => value },
			plugins: [],
			pluginEvents: {},
			logger: {
				info: () => {},
				warn: () => {},
				error: () => {},
			},
		});
	}, 120_000);

	afterAll(async () => {
		await kit?.teardown();
	});

	beforeEach(async () => {
		await kit.reset();
		cursor.clear();
	});

	const seedCustomer = () => {
		seq += 1;
		return kit.internalAdapter.createCustomer({
			email: `expiry-${Date.now()}-${seq}@example.com`,
			first_name: "Wanjiru",
			phone_number: `+2547${String(seq).padStart(8, "0")}`,
			external_id: `expiry-user-${Date.now()}-${seq}`,
		});
	};

	const seedMeter = () => {
		seq += 1;
		return kit.internalAdapter.createMeter(
			meterCreateSchema.parse({
				name: `Expiry calls ${seq}`,
				slug: `expiry_calls_${Date.now()}_${seq}`,
				event_name: `expiry.call.${seq}`,
				aggregation: UsageAggregation.SUM,
				aggregation_property: "quantity",
				active: true,
			}),
		);
	};

	const seedPack = (meterSlug: string, units: number, expiresDays?: number) => {
		seq += 1;
		const properties: CreditsPackProperties = {
			meter_slug: meterSlug,
			units,
		};
		if (expiresDays !== undefined) properties.expires_days = expiresDays;
		return kit.internalAdapter.createBenefit({
			type: BenefitType.CREDITS,
			name: `${units} credits ${seq}`,
			slug: `expiry-pack-${Date.now()}-${seq}`,
			properties,
		});
	};

	const seedPaidIntent = async (customerId: string) => {
		const intent = await kit.internalAdapter.createPaymentIntent({
			amount: AMOUNT,
			currency: Currency.KES,
			phone_number: "+254700000002",
			customer_id: customerId,
			provider: "DARAJA",
		});
		await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
			intent.id,
			[PaymentIntentStatus.REQUIRES_CONFIRMATION],
			{ status: PaymentIntentStatus.SUCCEEDED, completed_at: new Date() },
		);
		await runWithTransaction(kit.adapter, async () => {
			await postLedgerGroup(
				kit.adapter,
				paymentCapturedPosting({
					...KES_MPESA,
					amount: AMOUNT,
					tax: 0,
					sourceId: intent.id,
				}),
			);
		});
		return intent;
	};

	const grantPack = async (customerId: string, benefitId: string) => {
		const intent = await seedPaidIntent(customerId);
		await grantBenefitsForPurchase(context, {
			customerId,
			benefitIds: [benefitId],
			paymentIntentId: intent.id,
		});
		const { rows } = await kit.pool.query<{
			id: string;
			benefit_grant_id: string;
		}>(
			"select c.id, c.benefit_grant_id from customer_meter_credits c join benefit_grants g on g.id = c.benefit_grant_id where g.customer_id = $1 and g.benefit_id = $2",
			[stripPrefix(customerId), stripPrefix(benefitId)],
		);
		const [credit] = rows;
		if (!credit) throw new Error("The pack granted no credit");
		return { creditId: credit.id, grantId: credit.benefit_grant_id };
	};

	const openInvoice = async (customerId: string) =>
		stripPrefix(
			(
				await kit.internalAdapter.createInvoice({
					currency: "KES",
					customer_id: customerId,
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
				})
			).id,
		);

	const backdateExpiry = async (creditId: string) => {
		await kit.unguardedQuery(
			["customer_meter_credits"],
			"update customer_meter_credits set expires_at = now() - interval '1 hour' where id = $1",
			[creditId],
		);
		await kit.pool.query(
			"update customer_meter_credit_remainders set expires_at = now() - interval '1 hour', expiry_due_at = case when remaining > 0 then now() - interval '1 hour' else null end where customer_meter_credit_id = $1",
			[creditId],
		);
	};

	const available = async (customerId: string, meterId: string) => {
		const { rows } = await kit.pool.query<{ available: string }>(
			"select available from customer_meter_credit_balances where customer_id = $1 and meter_id = $2",
			[stripPrefix(customerId), stripPrefix(meterId)],
		);
		return Number(rows[0]?.available ?? 0);
	};

	const remainingOf = async (creditId: string) => {
		const { rows } = await kit.pool.query<{ remaining: string }>(
			"select remaining from customer_meter_credit_remainders where customer_meter_credit_id = $1",
			[creditId],
		);
		return Number(rows[0]?.remaining);
	};

	const adjustments = async (customerId: string): Promise<Adjustment[]> => {
		const { rows } = await kit.pool.query<{ amount: string; reason: string }>(
			"select amount, reason from customer_meter_credit_adjustments where customer_id = $1 order by created_at, id",
			[stripPrefix(customerId)],
		);
		return rows.map((row) => ({
			amount: Number(row.amount),
			reason: row.reason,
		}));
	};

	const drawnFrom = async (invoiceId: string) => {
		const { rows } = await kit.pool.query<{
			customer_meter_credit_id: string;
			amount: string;
		}>(
			"select a.customer_meter_credit_id, a.amount from customer_meter_credit_allocations a join customer_meter_credit_consumptions c on c.id = a.consumption_id where c.invoice_id = $1",
			[invoiceId],
		);
		return new Map(
			rows.map((row) => [row.customer_meter_credit_id, Number(row.amount)]),
		);
	};

	const stateChangedEvents = async () => {
		const { rows } = await kit.pool.query<{ total: string }>(
			"select count(*) as total from events where type = $1",
			[EventsEnum.CUSTOMER_STATE_CHANGED],
		);
		return Number(rows[0]?.total ?? 0);
	};

	const insertCredit = async (
		customerId: string,
		meterId: string,
		amount: number,
		expiresInDays?: number,
	) =>
		stripPrefix(
			(
				await kit.internalAdapter.insertCustomerMeterCredit({
					customer_id: customerId,
					meter_id: meterId,
					amount,
					expires_in_days: expiresInDays ?? null,
				})
			).id,
		);

	test("the credit that expires first is spent first, then the one granted first, and credits without an expiry last", async () => {
		const customer = await seedCustomer();
		const meter = await seedMeter();
		const forever = await insertCredit(customer.id, meter.id, 100);
		const inFiveDays = await insertCredit(customer.id, meter.id, 50, 5);
		const inTwoDays = await insertCredit(customer.id, meter.id, 50, 2);
		const laterInTwoDays = await insertCredit(customer.id, meter.id, 30, 2);
		const first = await openInvoice(customer.id);
		const second = await openInvoice(customer.id);
		const consume = (invoice: string, units: number) =>
			kit.internalAdapter.consumeMeterCredits(
				stripPrefix(customer.id),
				stripPrefix(meter.id),
				invoice,
				units,
				new Date(),
			);

		expect(await consume(first, 70)).toBe(70);
		expect(await consume(second, 100)).toBe(100);

		expect(Object.fromEntries(await drawnFrom(first))).toEqual({
			[inTwoDays]: 50,
			[laterInTwoDays]: 20,
		});
		expect(Object.fromEntries(await drawnFrom(second))).toEqual({
			[laterInTwoDays]: 10,
			[inFiveDays]: 50,
			[forever]: 40,
		});
		expect(await available(customer.id, meter.id)).toBe(60);
	}, 30_000);

	test("a credit serves an invoice only when the usage period ends strictly before the credit expires", async () => {
		const customer = await seedCustomer();
		const meter = await seedMeter();
		const forever = await insertCredit(customer.id, meter.id, 100);
		const expiring = await insertCredit(customer.id, meter.id, 50, 2);
		const {
			rows: [row],
		} = await kit.pool.query<{ expires_at: Date }>(
			"select expires_at from customer_meter_credits where id = $1",
			[expiring],
		);
		const expiresAt = row!.expires_at;
		const atExpiry = await openInvoice(customer.id);
		const justBefore = await openInvoice(customer.id);
		const consume = (invoice: string, periodEnd: Date) =>
			kit.internalAdapter.consumeMeterCredits(
				stripPrefix(customer.id),
				stripPrefix(meter.id),
				invoice,
				60,
				periodEnd,
			);

		expect(await consume(atExpiry, expiresAt)).toBe(60);
		expect(Object.fromEntries(await drawnFrom(atExpiry))).toEqual({
			[forever]: 60,
		});
		expect(await consume(justBefore, new Date(expiresAt.getTime() - 1))).toBe(
			60,
		);
		expect(Object.fromEntries(await drawnFrom(justBefore))).toEqual({
			[expiring]: 50,
			[forever]: 10,
		});
	}, 30_000);

	test("revoking a grant after its credits expired takes nothing more", async () => {
		const customer = await seedCustomer();
		const meter = await seedMeter();
		const pack = await seedPack(meter.slug, 100, 3);
		const { creditId, grantId } = await grantPack(customer.id, pack.id);
		await backdateExpiry(creditId);

		const taken = await kit.internalAdapter.revokeMeterCreditsForGrant(grantId);
		const restored =
			await kit.internalAdapter.restoreMeterCreditsForGrant(grantId);

		expect(taken).toBe(0);
		expect(restored).toBe(0);
		expect(await adjustments(customer.id)).toEqual([
			{ amount: -100, reason: "credit_expired" },
		]);
		expect(await available(customer.id, meter.id)).toBe(0);
		expect(await remainingOf(creditId)).toBe(0);
	}, 30_000);

	test("restoring a grant after its credits expired adds the units back and expires them again", async () => {
		const customer = await seedCustomer();
		const meter = await seedMeter();
		const pack = await seedPack(meter.slug, 100, 3);
		const { creditId, grantId } = await grantPack(customer.id, pack.id);
		expect(await kit.internalAdapter.revokeMeterCreditsForGrant(grantId)).toBe(
			-100,
		);
		await backdateExpiry(creditId);

		const restored =
			await kit.internalAdapter.restoreMeterCreditsForGrant(grantId);

		expect(restored).toBe(100);
		expect(await adjustments(customer.id)).toEqual([
			{ amount: -100, reason: "benefit_grant_revoked" },
			{ amount: 100, reason: "benefit_grant_restored" },
			{ amount: -100, reason: "credit_expired" },
		]);
		expect(await available(customer.id, meter.id)).toBe(0);
		expect(await remainingOf(creditId)).toBe(0);
	}, 30_000);

	test("voiding an invoice after the credits it spent expired adds the units back and expires them again", async () => {
		const customer = await seedCustomer();
		const meter = await seedMeter();
		const pack = await seedPack(meter.slug, 100, 3);
		const { creditId } = await grantPack(customer.id, pack.id);
		const invoice = await openInvoice(customer.id);
		expect(
			await kit.internalAdapter.consumeMeterCredits(
				stripPrefix(customer.id),
				stripPrefix(meter.id),
				invoice,
				40,
				new Date(),
			),
		).toBe(40);
		await backdateExpiry(creditId);
		expect(await kit.internalAdapter.expireMeterCredit(creditId)).toEqual({
			customer_id: customer.id,
			expired: 60,
		});

		await kit.internalAdapter.voidInvoice(invoice);

		expect(await adjustments(customer.id)).toEqual([
			{ amount: -60, reason: "credit_expired" },
			{ amount: 40, reason: "invoice_voided" },
			{ amount: -40, reason: "credit_expired" },
		]);
		expect(await available(customer.id, meter.id)).toBe(0);
		expect(await remainingOf(creditId)).toBe(0);
	}, 30_000);

	test("the sweep expires 100 credits per run, announces each change to its customer and finishes the rest on the next run", async () => {
		const meter = await seedMeter();
		const customers = [];
		for (let index = 0; index < 101; index++) {
			customers.push(await seedCustomer());
		}
		const credits: string[] = [];
		for (const customer of customers) {
			credits.push(await insertCredit(customer.id, meter.id, 10, 1));
		}
		for (const creditId of credits) await backdateExpiry(creditId);
		const sweep = () =>
			expireDueMeterCredits(context, kit.internalAdapter, kit.adapter, 100);

		const first = await sweep();
		const afterFirst = {
			expired: (
				await kit.pool.query<{ total: string }>(
					"select count(*) as total from customer_meter_credit_remainders where remaining = 0",
				)
			).rows[0]?.total,
			announced: await stateChangedEvents(),
		};
		const second = await sweep();
		const third = await sweep();

		expect(first).toMatchObject({ expired: 100, failed: 0 });
		expect(afterFirst).toEqual({ expired: 100, announced: 100 });
		expect(second).toMatchObject({ expired: 1, failed: 0 });
		expect(third).toMatchObject({ expired: 0, failed: 0 });
		expect(await stateChangedEvents()).toBe(101);
		for (const creditId of credits) {
			expect(await remainingOf(creditId)).toBe(0);
		}
	}, 120_000);

	test("the sweep holds a credit while the renewal that spends it is pending and expires it once the subscription renews", async () => {
		const customer = await seedCustomer();
		const meter = await seedMeter();
		seq += 1;
		const product = await kit.internalAdapter.createProduct(
			productCreateRequestSchema.parse({
				name: `Expiry plan ${seq}`,
				type: Product.SERVICE,
			}),
		);
		const price = await kit.internalAdapter.createPrice(
			priceCreateSchema.parse({
				product_id: product.id,
				meter_id: meter.id,
				unit_amount: 100,
				currency: Currency.KES,
				type: Price.METERED,
				pricing_model: Model.PER_UNIT,
				usage_aggregation: UsageAggregation.SUM,
				billing_interval: "MONTH",
				billing_interval_count: 1,
			}),
		);
		const subscription = await kit.internalAdapter.createSubscription({
			customer_id: customer.id,
			items: [{ price_id: price.id, quantity: 1 }],
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 7,
			cancel_at_period_end: false,
		});
		const creditId = await insertCredit(customer.id, meter.id, 10, 1);
		await backdateExpiry(creditId);
		const {
			rows: [credit],
		} = await kit.pool.query<{ expires_at: Date }>(
			"select expires_at from customer_meter_credits where id = $1",
			[creditId],
		);
		const expiresAt = credit!.expires_at;
		const placeSubscription = (end: Date) =>
			kit.pool.query(
				"update subscriptions set status = $2, current_period_start = $3, current_period_end = $4 where id = $1",
				[
					stripPrefix(subscription.id),
					SubscriptionStatus.ACTIVE,
					new Date(end.getTime() - 30 * 24 * HOUR_MS),
					end,
				],
			);
		await placeSubscription(new Date(expiresAt.getTime() - HOUR_MS));
		const announcedBefore = await stateChangedEvents();

		const held = await expireDueMeterCredits(
			context,
			kit.internalAdapter,
			kit.adapter,
			100,
		);
		const heldDirectly = await kit.internalAdapter.expireMeterCredit(creditId);

		expect(held).toMatchObject({ expired: 0, failed: 0 });
		expect(heldDirectly?.expired).toBe(0);
		expect(await remainingOf(creditId)).toBe(10);
		expect(await stateChangedEvents()).toBe(announcedBefore);

		await placeSubscription(new Date(expiresAt.getTime() + 30 * 24 * HOUR_MS));
		const released = await expireDueMeterCredits(
			context,
			kit.internalAdapter,
			kit.adapter,
			100,
		);

		expect(released).toMatchObject({ expired: 1, failed: 0 });
		expect(await remainingOf(creditId)).toBe(0);
		expect(await stateChangedEvents()).toBe(announcedBefore + 1);
	}, 60_000);

	test("customer state, the credit list and meter usage report the same live balance when one credit has expired unswept", async () => {
		const customer = await seedCustomer();
		const meter = await seedMeter();
		const forever = await seedPack(meter.slug, 100);
		const inFiveDays = await seedPack(meter.slug, 60, 5);
		const lapsed = await seedPack(meter.slug, 50, 1);
		const packs = [
			{ ...(await grantPack(customer.id, forever.id)), benefit: forever },
			{ ...(await grantPack(customer.id, inFiveDays.id)), benefit: inFiveDays },
			{ ...(await grantPack(customer.id, lapsed.id)), benefit: lapsed },
		];
		const spend = async (units: number) =>
			kit.internalAdapter.consumeMeterCredits(
				stripPrefix(customer.id),
				stripPrefix(meter.id),
				await openInvoice(customer.id),
				units,
				new Date(),
			);
		expect(await spend(30)).toBe(30);
		await backdateExpiry(packs[2]!.creditId);
		expect(await spend(10)).toBe(10);
		const now = new Date();

		const state = await buildCustomerState(kit.internalAdapter, customer.id);
		const usage = await kit.internalAdapter.getMeterUsage(
			meter.id,
			stripPrefix(customer.id),
			new Date(now.getTime() - 24 * HOUR_MS),
			now,
		);
		const balances = await kit.internalAdapter.findMeterCreditBalances(
			customer.id,
			[meter.id],
			now,
		);

		const entries = (state?.benefits ?? []).flatMap((benefit) =>
			benefit.type === "CREDITS" ? [benefit] : [],
		);
		expect(entries).toHaveLength(3);
		for (const entry of entries) expect(entry.available).toBe(150);
		expect(usage.available_credits).toBe(150);
		expect(balances).toEqual([
			{
				meter_id: expect.stringContaining(stripPrefix(meter.id)),
				available: 150,
			},
		]);
		const listed = entries
			.flatMap((entry) => entry.credits)
			.map((credit) => ({
				grant: stripPrefix(credit.grant_id),
				remaining: credit.remaining,
			}))
			.sort((a, b) => a.grant.localeCompare(b.grant));
		expect(listed).toEqual(
			packs
				.map((pack, index) => ({
					grant: pack.grantId,
					remaining: [100, 50, 0][index] ?? -1,
				}))
				.sort((a, b) => a.grant.localeCompare(b.grant)),
		);
		expect(
			entries
				.flatMap((entry) => entry.credits)
				.reduce((sum, credit) => sum + credit.remaining, 0),
		).toBe(150);
	}, 60_000);
});
