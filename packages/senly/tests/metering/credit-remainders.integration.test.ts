import {
	BenefitType,
	CollectionMethod,
	Currency,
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

import {
	grantBenefitsForPurchase,
	revokeBenefitsForScope,
} from "@/core/benefits/grant-service";
import { runWithTransaction } from "@/core/context";
import { stripPrefix } from "@/core/db/utils";
import { postLedgerGroup } from "@/core/ledger/ledger-writer";
import { paymentCapturedPosting } from "@/core/ledger/postings";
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

type CreditPackProperties = {
	meter_slug: string;
	units: number;
	expires_days?: number;
};

type CreditLedgerRow = {
	id: string;
	amount: string;
	remaining: string;
	revoked: string;
	restores: string;
	expires_at: Date | null;
	expiry_due_at: Date | null;
	allocated: string;
	adjusted: string;
	taken: string;
	given: string;
	restored: string;
};

type CreditLedger = {
	id: string;
	amount: number;
	remaining: number;
	revoked: number;
	restores: number;
	expiresAt: Date | null;
	expiryDueAt: Date | null;
	allocated: number;
	adjusted: number;
	taken: number;
	given: number;
	restored: number;
};

type Snapshot = {
	remainders: Array<Pick<CreditLedger, "id" | "remaining" | "revoked">>;
	available: number;
	adjustments: number;
	consumptions: number;
	allocations: number;
};

describe.skipIf(skip !== null)(
	"meter credit remainders against a ledger replay (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;
		let seq = 0;

		beforeAll(async () => {
			kit = await createTestDatabase();
			context = partialFake<PaymentContext>({
				options: { version: DEFAULT_VERSION },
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
		});

		const seedCustomer = () => {
			seq += 1;
			return kit.internalAdapter.createCustomer({
				email: `remainder-${Date.now()}-${seq}@example.com`,
				first_name: "Akinyi",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
		};

		const seedMeter = async () => {
			seq += 1;
			return kit.internalAdapter.createMeter(
				meterCreateSchema.parse({
					name: `Remainder calls ${seq}`,
					slug: `remainder_calls_${Date.now()}_${seq}`,
					event_name: `remainder.call.${seq}`,
					aggregation: UsageAggregation.SUM,
					aggregation_property: "quantity",
					active: true,
				}),
			);
		};

		const seedPack = (
			meterSlug: string,
			units: number,
			expiresDays?: number,
		) => {
			seq += 1;
			const properties: CreditPackProperties = {
				meter_slug: meterSlug,
				units,
			};
			if (expiresDays !== undefined) {
				properties.expires_days = expiresDays;
			}
			return kit.internalAdapter.createBenefit({
				type: BenefitType.CREDITS,
				name: `${units} credits ${seq}`,
				slug: `remainder-pack-${Date.now()}-${seq}`,
				properties,
			});
		};

		const seedSubscription = async (
			customerId: string,
			benefitIds: string[],
		) => {
			seq += 1;
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Remainder plan ${Date.now()}-${seq}`,
					type: Product.SERVICE,
				}),
			);
			for (const benefitId of benefitIds) {
				await kit.internalAdapter.attachProductBenefit(product.id, benefitId);
			}
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: AMOUNT,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: customerId,
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
			await setSubscriptionStatus(subscription.id, SubscriptionStatus.ACTIVE);
			return subscription;
		};

		const setSubscriptionStatus = (
			subscriptionId: string,
			status: SubscriptionStatus,
		) =>
			kit.pool.query("update subscriptions set status = $2 where id = $1", [
				stripPrefix(subscriptionId),
				status,
			]);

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

		const openInvoice = async (customerId: string) =>
			(
				await kit.internalAdapter.createInvoice({
					currency: "KES",
					customer_id: customerId,
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
				})
			).id;

		const ledger = async (customerId: string): Promise<CreditLedger[]> => {
			const { rows } = await kit.pool.query<CreditLedgerRow>(
				`select c.id,
				        c.amount,
				        r.remaining,
				        r.revoked,
				        r.restores,
				        r.expires_at,
				        r.expiry_due_at,
				        coalesce((select sum(a.amount) from customer_meter_credit_allocations a where a.customer_meter_credit_id = c.id), 0) as allocated,
				        coalesce((select sum(j.amount) from customer_meter_credit_adjustments j where j.customer_meter_credit_id = c.id), 0) as adjusted,
				        coalesce((select sum(-j.amount) from customer_meter_credit_adjustments j where j.customer_meter_credit_id = c.id and j.reason = 'benefit_grant_revoked'), 0) as taken,
				        coalesce((select sum(j.amount) from customer_meter_credit_adjustments j where j.customer_meter_credit_id = c.id and j.reason = 'benefit_grant_restored'), 0) as given,
				        (select count(*) from customer_meter_credit_adjustments j where j.customer_meter_credit_id = c.id and j.reason = 'benefit_grant_restored') as restored
				   from customer_meter_credits c
				   join customer_meter_credit_remainders r on r.customer_meter_credit_id = c.id
				  where c.customer_id = $1
				  order by c.created_at, c.id`,
				[stripPrefix(customerId)],
			);
			return rows.map((row) => ({
				id: String(row.id),
				amount: Number(row.amount),
				remaining: Number(row.remaining),
				revoked: Number(row.revoked),
				restores: Number(row.restores),
				expiresAt: row.expires_at,
				expiryDueAt: row.expiry_due_at,
				allocated: Number(row.allocated),
				adjusted: Number(row.adjusted),
				taken: Number(row.taken),
				given: Number(row.given),
				restored: Number(row.restored),
			}));
		};

		const storedAvailable = async (customerId: string) => {
			const { rows } = await kit.pool.query<{ total: string }>(
				"select coalesce(sum(available), 0) as total from customer_meter_credit_balances where customer_id = $1",
				[stripPrefix(customerId)],
			);
			return Number(rows[0]?.total ?? 0);
		};

		const rowCount = async (table: string, customerId: string) => {
			const { rows } = await kit.pool.query<{ total: string }>(
				`select count(*) as total from ${table} where customer_id = $1`,
				[stripPrefix(customerId)],
			);
			return Number(rows[0]?.total ?? 0);
		};

		const snapshot = async (customerId: string): Promise<Snapshot> => ({
			remainders: (await ledger(customerId)).map(
				({ id, remaining, revoked }) => ({ id, remaining, revoked }),
			),
			available: await storedAvailable(customerId),
			adjustments: await rowCount(
				"customer_meter_credit_adjustments",
				customerId,
			),
			consumptions: await rowCount(
				"customer_meter_credit_consumptions",
				customerId,
			),
			allocations: await rowCount(
				"customer_meter_credit_allocations",
				customerId,
			),
		});

		const expectReplayAgrees = async (customerId: string) => {
			const credits = await ledger(customerId);
			for (const credit of credits) {
				expect(credit.remaining, `remaining of ${credit.id}`).toBe(
					credit.amount - credit.allocated + credit.adjusted,
				);
				expect(credit.revoked, `revoked of ${credit.id}`).toBe(
					credit.taken - credit.given,
				);
				expect(credit.restores, `restores of ${credit.id}`).toBe(
					credit.restored,
				);
				expect(
					credit.expiryDueAt?.getTime() ?? null,
					`expiry_due_at of ${credit.id}`,
				).toBe(
					credit.remaining > 0 ? (credit.expiresAt?.getTime() ?? null) : null,
				);
			}
			expect(await storedAvailable(customerId)).toBe(
				credits.reduce((sum, credit) => sum + credit.remaining, 0),
			);
		};

		const step = async <T>(
			customerId: string,
			run: () => Promise<T>,
			rerun: () => Promise<T>,
		) => {
			await run();
			await expectReplayAgrees(customerId);
			const settled = await snapshot(customerId);
			await rerun();
			await expectReplayAgrees(customerId);
			expect(await snapshot(customerId)).toEqual(settled);
		};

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

		test("available equals the sum of remainders, and every remainder matches the replay, after each grant, consume, revoke, restore, void and expire", async () => {
			const customer = await seedCustomer();
			const customerId = stripPrefix(customer.id);
			const meter = await seedMeter();
			const meterId = stripPrefix(meter.id);
			const open = await seedPack(meter.slug, 100);
			const dated = await seedPack(meter.slug, 60, 5);
			const shortLived = await seedPack(meter.slug, 25, 1);
			const subscription = await seedSubscription(customer.id, [
				open.id,
				dated.id,
			]);
			const subscriptionScope = {
				customerId: customer.id,
				benefitIds: [open.id, dated.id],
				subscriptionId: subscription.id,
			};
			const intent = await seedPaidIntent(customer.id);
			const purchaseScope = {
				customerId: customer.id,
				benefitIds: [shortLived.id],
				paymentIntentId: intent.id,
			};
			const invoices = {
				a: await openInvoice(customer.id),
				b: await openInvoice(customer.id),
				c: await openInvoice(customer.id),
			};
			const consume = (invoice: string, units: number) =>
				kit.internalAdapter.consumeMeterCredits(
					customerId,
					meterId,
					stripPrefix(invoice),
					units,
					new Date(),
				);
			const grantSubscriptionPacks = () =>
				grantBenefitsForPurchase(context, subscriptionScope);
			const revokeSubscriptionPacks = async () => {
				await setSubscriptionStatus(subscription.id, SubscriptionStatus.UNPAID);
				await revokeBenefitsForScope(context, {
					customerId: customer.id,
					subscriptionId: subscription.id,
				});
			};
			const restoreSubscriptionPacks = async () => {
				await setSubscriptionStatus(subscription.id, SubscriptionStatus.ACTIVE);
				await grantBenefitsForPurchase(context, subscriptionScope);
			};
			const voidInvoice = (invoice: string) =>
				kit.internalAdapter.voidInvoice(invoice);
			const expireEveryCredit = async () => {
				for (const credit of await ledger(customerId)) {
					await kit.internalAdapter.expireMeterCredit(credit.id);
				}
			};

			await step(customerId, grantSubscriptionPacks, grantSubscriptionPacks);
			expect(await storedAvailable(customerId)).toBe(160);

			await step(
				customerId,
				() => grantBenefitsForPurchase(context, purchaseScope),
				() => grantBenefitsForPurchase(context, purchaseScope),
			);
			expect(await storedAvailable(customerId)).toBe(185);

			await step(
				customerId,
				() => consume(invoices.a, 120),
				() => consume(invoices.a, 120),
			);
			await step(
				customerId,
				() => consume(invoices.b, 30),
				() => consume(invoices.b, 30),
			);
			expect(await storedAvailable(customerId)).toBe(35);

			await step(customerId, revokeSubscriptionPacks, revokeSubscriptionPacks);
			await step(
				customerId,
				() => voidInvoice(invoices.b),
				() => voidInvoice(invoices.b),
			);
			await step(
				customerId,
				() => consume(invoices.c, 10),
				() => consume(invoices.c, 10),
			);
			await step(
				customerId,
				restoreSubscriptionPacks,
				restoreSubscriptionPacks,
			);
			await step(
				customerId,
				() => voidInvoice(invoices.a),
				() => voidInvoice(invoices.a),
			);

			for (const credit of await ledger(customerId)) {
				if (credit.expiresAt) await backdateExpiry(credit.id);
			}
			await step(customerId, expireEveryCredit, expireEveryCredit);
			await step(customerId, revokeSubscriptionPacks, revokeSubscriptionPacks);
			await step(
				customerId,
				restoreSubscriptionPacks,
				restoreSubscriptionPacks,
			);

			const final = await ledger(customerId);
			expect(
				final.filter((credit) => credit.expiresAt !== null),
				"every dated credit expired",
			).toSatisfy((dated: CreditLedger[]) =>
				dated.every((credit) => credit.remaining === 0),
			);
			expect(final.find((credit) => credit.expiresAt === null)).toMatchObject({
				amount: 100,
			});
		}, 120_000);
	},
);
