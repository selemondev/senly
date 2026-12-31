import { ApiError } from "@senly/errors";
import { DARAJA_CATALOG_NETWORK } from "@senly/provider/catalog";
import {
	comparePhones,
	maskedPhoneMatches,
} from "@senly/provider/daraja/protocol";
import {
	AuditActor,
	BillingInterval,
	CheckoutSessionMode,
	CheckoutSessionStatus,
	CollectionMethod,
	CreditNoteOutcome,
	CreditNoteReason,
	Currency,
	Discount,
	DiscountDuration,
	LedgerAccount,
	LedgerDirection,
	PaymentIntentStatus,
	Price,
	Product,
	ProrationBehavior,
	RefundStatus,
	TaxBehavior,
} from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { settleCheckoutForPaidIntent } from "@/core/checkout/settle-paid-checkout";
import { runWithTransaction } from "@/core/context";
import { createCreditNote } from "@/core/credit-notes/credit-notes";
import { stripPrefix } from "@/core/db/utils";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import { applySucceededPaymentToInvoice } from "@/core/invoices/settle-invoice";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { postPaymentCapture } from "@/core/payments/capture";
import { recordExternalReversal } from "@/core/payments/external-reversal";
import type { PaymentIntentResponse } from "@/core/schemas";
import {
	agentLineItemRequestSchema,
	CheckoutSessionCreateRequestSchema,
	creditNoteCreateRequestSchema,
	invoiceCreateRequestSchema,
	invoiceItemCreateSchema,
	subscriptionCreateRequestSchema,
	subscriptionItemCreateSchema,
	subscriptionSchedulePhaseItemSchema,
} from "@/core/schemas";
import {
	addBillingPeriods,
	firstBillingPeriod,
	nextBillingPeriodEnd,
} from "@/core/subscriptions/billing-period";
import type { PaymentContext } from "@/core/types/context";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const INT32_MAX = 2_147_483_647;
const SAMPLE_UUID = "00000000-0000-4000-8000-000000000001";

const mulberry32 = (seed: number) => {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
};

describe("chaos & fuzz: billing periods, DST transitions, Daraja phones, and schema bounds", () => {
	test("fuzzes 2,000 randomized billing-period and DST transition schedules without loops or negative intervals", () => {
		const rand = mulberry32(0xdeadbeef);
		const zones = [
			"America/New_York",
			"America/Los_Angeles",
			"Europe/London",
			"Europe/Berlin",
			"Australia/Sydney",
			"Pacific/Auckland",
			"Africa/Nairobi",
			"UTC",
		] as const;
		const intervals = ["DAY", "WEEK", "MONTH", "YEAR"] as const;
		const dstHotspots = [
			Date.UTC(2026, 2, 8, 6, 30, 0),
			Date.UTC(2026, 10, 1, 5, 30, 0),
			Date.UTC(2026, 10, 1, 6, 30, 0),
			Date.UTC(2026, 9, 25, 1, 30, 0),
			Date.UTC(2028, 1, 29, 12, 0, 0),
			Date.UTC(2099, 1, 28, 23, 30, 0),
		];

		for (let trial = 0; trial < 2_000; trial += 1) {
			const zone = zones[Math.floor(rand() * zones.length)]!;
			const interval = intervals[Math.floor(rand() * intervals.length)]!;
			const count = 1 + Math.floor(rand() * 6);
			const baseMs =
				rand() < 0.65
					? dstHotspots[Math.floor(rand() * dstHotspots.length)]! +
						Math.floor((rand() - 0.5) * 4 * 3600_000)
					: Date.UTC(2024 + Math.floor(rand() * 12), 0, 1) +
						Math.floor(rand() * 365 * 86_400_000);
			const start = new Date(baseMs);
			const anchored = rand() < 0.5;
			const dayOfMonth =
				anchored && (interval === "MONTH" || interval === "YEAR")
					? rand() < 0.7
						? 28 + Math.floor(rand() * 4)
						: 1 + Math.floor(rand() * 27)
					: null;
			const maxAnchorMs = addBillingPeriods(
				start,
				interval,
				count,
				zone,
			).getTime();
			const spanMs = Math.max(1_000, maxAnchorMs - baseMs);
			const anchor =
				anchored && dayOfMonth === null
					? new Date(baseMs + 1_000 + Math.floor(rand() * (spanMs - 1_000)))
					: null;

			const first = firstBillingPeriod({
				start,
				trialEnd: null,
				interval,
				intervalCount: count,
				zone,
				anchor,
				dayOfMonth,
			});

			expect(first.periodEnd.getTime()).toBeGreaterThan(
				first.periodStart.getTime(),
			);
			expect(
				addBillingPeriods(first.anchor, interval, count, zone, 0).getTime(),
			).toBe(first.anchor.getTime());
			if (!anchored) {
				expect(first.fullPeriodStart.getTime()).toBe(
					first.periodStart.getTime(),
				);
			}

			let end = first.periodEnd;
			for (let step = 0; step < 6; step += 1) {
				const next = nextBillingPeriodEnd(
					first.anchor,
					end,
					interval,
					count,
					zone,
				);
				expect(next.getTime()).toBeGreaterThan(end.getTime());
				end = next;
			}
		}
	});

	test("fuzzes 2,000 randomized Daraja phone mask pairs for exact wildcard, overlap, and mismatch invariants", () => {
		const rand = mulberry32(0xfeedface);
		const randomDigit = () => String(Math.floor(rand() * 10));
		const randomPhone = () => {
			const prefix = rand() < 0.5 ? "7" : "1";
			let rest = "";
			for (let i = 0; i < 8; i += 1) rest += randomDigit();
			return `254${prefix}${rest}`;
		};
		const maskPhone = (phone: string, maskProb: number) =>
			[...phone].map((ch) => (rand() < maskProb ? "*" : ch)).join("");

		for (let trial = 0; trial < 2_000; trial += 1) {
			const aRaw = randomPhone();
			const bRaw = rand() < 0.5 ? aRaw : randomPhone();
			const a = maskPhone(aRaw, rand());
			const b = maskPhone(bRaw, rand());

			let hasMismatch = false;
			let subMatches = 0;
			for (let i = 0; i < 12; i += 1) {
				if (a[i] === "*" || b[i] === "*") continue;
				if (a[i] !== b[i]) {
					hasMismatch = true;
					break;
				}
				if (i >= 3) subMatches += 1;
			}
			const expected = hasMismatch
				? "mismatch"
				: subMatches >= 3
					? "match"
					: "unknown";
			expect(comparePhones(a, b)).toBe(expected);
			expect(maskedPhoneMatches(a, b)).toBe(expected === "match");
		}
	});

	test("fuzzes extreme integer bounds and duplicate credit-note lines across API schemas", () => {
		const badQuantities = [
			-1,
			0,
			1.5,
			INT32_MAX + 1,
			2 ** 32,
			Number.MAX_SAFE_INTEGER,
			Number.POSITIVE_INFINITY,
			Number.NaN,
		];
		for (const quantity of badQuantities) {
			expect(
				subscriptionCreateRequestSchema.safeParse({
					customer_id: `cus_${SAMPLE_UUID}`,
					items: [{ price_id: `price_${SAMPLE_UUID}`, quantity }],
				}).success,
			).toBe(false);
			expect(
				subscriptionItemCreateSchema.safeParse({
					subscription_id: `sub_${SAMPLE_UUID}`,
					price_id: `price_${SAMPLE_UUID}`,
					quantity,
				}).success,
			).toBe(false);
			expect(
				subscriptionSchedulePhaseItemSchema.safeParse({
					price_id: `price_${SAMPLE_UUID}`,
					quantity,
				}).success,
			).toBe(false);
			expect(
				invoiceItemCreateSchema.safeParse({
					invoice_id: `in_${SAMPLE_UUID}`,
					description: "Fuzz",
					quantity,
					unit_amount: 100,
					currency: Currency.KES,
				}).success,
			).toBe(false);
			expect(
				agentLineItemRequestSchema.safeParse({
					price_id: `price_${SAMPLE_UUID}`,
					quantity,
				}).success,
			).toBe(false);
		}

		for (const days of [
			-5,
			0,
			3651,
			10_000,
			INT32_MAX,
			Number.MAX_SAFE_INTEGER,
		]) {
			expect(
				invoiceCreateRequestSchema.safeParse({
					customer_id: `cus_${SAMPLE_UUID}`,
					currency: Currency.KES,
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: days,
				}).success,
			).toBe(false);
			expect(
				CheckoutSessionCreateRequestSchema.safeParse({
					mode: CheckoutSessionMode.SUBSCRIPTION,
					currency: Currency.KES,
					customer_email: "fuzz@example.com",
					line_items: [{ price_id: `price_${SAMPLE_UUID}`, quantity: 1 }],
					days_until_due: days,
				}).success,
			).toBe(false);
		}

		expect(
			creditNoteCreateRequestSchema.safeParse({
				invoice_id: `in_${SAMPLE_UUID}`,
				outcome: CreditNoteOutcome.CUSTOMER_BALANCE,
				reason: CreditNoteReason.ORDER_CHANGE,
				lines: [
					{ invoice_item_id: "il_1", amount: 500 },
					{ invoice_item_id: "il_2", amount: 500 },
					{ invoice_item_id: "il_1", amount: 500 },
				],
			}).success,
		).toBe(false);
	});
});

describe.skipIf(skip !== null)(
	"chaos & concurrency storms against real PostgreSQL",
	() => {
		let kit: TestDatabase;
		let seq = 0;

		const registry = createTestPaymentRegistry();
		beforeAll(async () => {
			kit = await createTestDatabase(undefined, () => registry);
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		const makeContext = (): PaymentContext =>
			partialFake<PaymentContext>({
				options: { version: DEFAULT_VERSION, rateLimit: { enabled: false } },
				version: DEFAULT_VERSION,
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				paymentRegistry: registry,
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				logger: partialFake<PaymentContext["logger"]>({
					info: () => {},
					warn: () => {},
					error: () => {},
				}),
			});

		test("6-way concurrent STK receipt claim storm lets strictly 1 intent win and keeps 1 receipt row", async () => {
			const intents = [];
			for (let i = 0; i < 6; i += 1) {
				seq += 1;
				const customer = await kit.internalAdapter.createCustomer({
					email: `chaos-stk-${seq}@example.com`,
					first_name: `Storm${i}`,
					phone_number: `+254719${String(100_000 + seq).slice(-6)}`,
				});
				const pi = await kit.internalAdapter.createPaymentIntent({
					amount: 10_000,
					currency: Currency.KES,
					customer_id: customer.id,
					provider: "daraja",
				});
				const paid =
					(await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
						pi.id,
						[PaymentIntentStatus.REQUIRES_CONFIRMATION],
						{ status: PaymentIntentStatus.SUCCEEDED, completed_at: new Date() },
					))!;
				intents.push(paid);
			}

			const receiptNo = "QKCHAOSSTORM01";
			const results = await Promise.allSettled(
				intents.map((intent) =>
					kit.internalAdapter.recordPushPromptReceipt({
						provider: "daraja",
						provider_transaction_id: receiptNo,
						payment_reference: receiptNo,
						amount: 10_000,
						currency: Currency.KES,
						provider_transaction_time: "20261217120000",
						occurred_at: Math.floor(Date.now() / 1000),
						account: "174379",
						payer_phone_number: "254719100001",
						normalized_payer_phone_number: "254719100001",
						payer_is_masked: false,
						payment_intent_id: intent.id,
						raw: { provider_receipt_number: receiptNo },
						network: DARAJA_CATALOG_NETWORK.id,
						asset_id: Currency.KES,
						asset_amount: "10000",
					}),
				),
			);

			const wins = results.filter((r) => r.status === "fulfilled");
			const losses = results.filter((r) => r.status === "rejected");
			expect(wins).toHaveLength(1);
			expect(losses).toHaveLength(5);
			for (const loss of losses) {
				if (loss.status !== "rejected") continue;
				const ok =
					(loss.reason instanceof ApiError &&
						loss.reason.errorCode === "PAYMENT_RECEIPT_ALREADY_CLAIMED") ||
					isUniqueConstraintViolation(loss.reason);
				expect(ok).toBe(true);
			}

			const { rows } = await kit.pool.query<{ payment_intent_id: string }>(
				"select payment_intent_id from payment_receipts where provider_transaction_id = $1",
				[receiptNo],
			);
			expect(rows).toHaveLength(1);
		});

		test("6-way concurrent checkout completion storm completes strictly once for the live intent and credits superseded intents", async () => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `chaos-cs-${seq}@example.com`,
				first_name: "Checkout",
				phone_number: `+254718${String(100_000 + seq).slice(-6)}`,
			});
			const product = await kit.internalAdapter.createProduct({
				name: "Chaos Item",
				type: Product.SERVICE,
				active: true,
			});
			const price = await kit.internalAdapter.createPrice({
				product_id: product.id,
				unit_amount: 7_500,
				currency: Currency.KES,
				type: Price.ONE_TIME,
				pricing_model: "FLAT",
				active: true,
				tax_behavior: TaxBehavior.EXCLUSIVE,
			});
			const session = await kit.internalAdapter.createCheckoutSession({
				customer_id: customer.id,
				customer_email: customer.email,
				mode: CheckoutSessionMode.PAYMENT,
				currency: Currency.KES,
				success_url: "/checkout/success",
				cancel_url: "/checkout/cancel",
				line_items: [
					{
						price_id: price.id,
						quantity: 1,
					},
				],
			});

			const intents: PaymentIntentResponse[] = [];
			for (let i = 0; i < 6; i += 1) {
				const pi = await kit.internalAdapter.createPaymentIntent({
					amount: 7_500,
					currency: Currency.KES,
					customer_id: customer.id,
					provider: "daraja",
					metadata: { checkout_session_id: session.id },
				});
				const paid =
					(await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
						pi.id,
						[PaymentIntentStatus.REQUIRES_CONFIRMATION],
						{
							status: PaymentIntentStatus.SUCCEEDED,
							provider_transaction_id: `CHAOS_CS_${i}`,
							completed_at: new Date(),
						},
					))!;
				intents.push(paid);
			}
			const liveIntent = intents[5]!;
			await kit.pool.query(
				"update checkout_sessions set payment_intent_id = $1 where id = $2",
				[stripPrefix(liveIntent.id), stripPrefix(session.id)],
			);

			const completedResults = await Promise.all(
				intents.map((intent) =>
					kit.internalAdapter.completeOpenCheckoutSession(
						stripPrefix(session.id),
						Math.floor(Date.now() / 1000),
						undefined,
						Currency.KES,
						intent.id,
					),
				),
			);
			const winners = completedResults.filter((r) => r !== null);
			expect(winners).toHaveLength(1);
			expect(winners[0]?.status).toBe(CheckoutSessionStatus.COMPLETE);
			expect(winners[0]?.payment_intent_id).toBe(liveIntent.id);

			const context = makeContext();
			const originalFindByPi =
				kit.internalAdapter.findCheckoutSessionByPaymentIntentId.bind(
					kit.internalAdapter,
				);
			const staleAdapter = {
				...kit.internalAdapter,
				findCheckoutSessionByPaymentIntentId: async (piId: string) => {
					if (stripPrefix(piId) === stripPrefix(intents[0]!.id)) {
						return kit.internalAdapter.findCheckoutSessionById(
							stripPrefix(session.id),
						);
					}
					return originalFindByPi(piId);
				},
			};
			await settleCheckoutForPaidIntent(
				context,
				staleAdapter,
				kit.adapter,
				intents[0]!,
				{
					apiVersion: DEFAULT_VERSION,
					requestId: "chaos-stale-0",
					provider: "daraja",
					providerAccountId: "daraja:default",
					refundMode: "none",
				},
			);
			const { rows: balRows } = await kit.pool.query<{ balance: string }>(
				"select balance from customer_balances where customer_id = $1 and currency = 'KES'",
				[stripPrefix(customer.id)],
			);
			expect(Number(balRows[0]?.balance ?? 0)).toBe(7_500);
		});

		test("8-way concurrent discount redemption + mixed-interval subscription chaos enforces max_uses and interval uniformity", async () => {
			const discount = await kit.internalAdapter.createDiscount({
				code: "CHAOSMAX2",
				name: "Chaos Max 2",
				type: Discount.PERCENTAGE,
				percent_off: 10,
				currency: Currency.KES,
				minimum_amount: 0,
				maximum_discount_amount: 100_000_000,
				max_uses: 2,
				max_uses_per_customer: 1,
				duration: DiscountDuration.ONCE,
				applies_to_all_products: true,
				applies_to_all_prices: true,
				applies_to_all_customers: true,
				first_time_customer_only: false,
			});

			const drafts = [];
			for (let i = 0; i < 8; i += 1) {
				seq += 1;
				const customer = await kit.internalAdapter.createCustomer({
					email: `chaos-disc-${seq}@example.com`,
					first_name: `Disc${i}`,
					phone_number: `+254717${String(100_000 + seq).slice(-6)}`,
				});
				const inv = await kit.internalAdapter.createInvoice({
					customer_id: customer.id,
					currency: Currency.KES,
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
				});
				drafts.push(inv);
			}

			const outcomes = await Promise.allSettled(
				drafts.map((inv) =>
					kit.internalAdapter.createInvoiceItem({
						invoice_id: inv.id,
						description: "Discounted seat",
						quantity: 1,
						unit_amount: 50_000,
						currency: Currency.KES,
						discount_id: discount.id,
					}),
				),
			);
			expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(2);
			expect(outcomes.filter((o) => o.status === "rejected")).toHaveLength(6);

			const { rows: redRows } = await kit.pool.query<{ count: string }>(
				"select count(*)::text as count from discount_redemptions where discount_id = $1",
				[stripPrefix(discount.id)],
			);
			expect(Number(redRows[0]?.count ?? 0)).toBe(2);

			const prod = await kit.internalAdapter.createProduct({
				name: "Cadence",
				type: Product.SERVICE,
				active: true,
			});
			const monthly = await kit.internalAdapter.createPrice({
				product_id: prod.id,
				unit_amount: 10_000,
				currency: Currency.KES,
				type: Price.RECURRING,
				pricing_model: "FLAT",
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
				active: true,
				tax_behavior: TaxBehavior.EXCLUSIVE,
			});
			const monthly2 = await kit.internalAdapter.createPrice({
				product_id: prod.id,
				unit_amount: 15_000,
				currency: Currency.KES,
				type: Price.RECURRING,
				pricing_model: "FLAT",
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
				active: true,
				tax_behavior: TaxBehavior.EXCLUSIVE,
			});
			const yearly = await kit.internalAdapter.createPrice({
				product_id: prod.id,
				unit_amount: 100_000,
				currency: Currency.KES,
				type: Price.RECURRING,
				pricing_model: "FLAT",
				billing_interval: BillingInterval.YEAR,
				billing_interval_count: 1,
				active: true,
				tax_behavior: TaxBehavior.EXCLUSIVE,
			});
			seq += 1;
			const subCust = await kit.internalAdapter.createCustomer({
				email: `chaos-cadence-${seq}@example.com`,
				first_name: "Cadence",
				phone_number: `+254716${String(100_000 + seq).slice(-6)}`,
			});
			const sub = await kit.internalAdapter.createSubscription({
				customer_id: subCust.id,
				currency: Currency.KES,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				trial_period_days: 7,
				cancel_at_period_end: false,
				items: [{ price_id: monthly.id, quantity: 1 }],
			});
			const cadenceOutcomes = await Promise.allSettled([
				kit.internalAdapter.updateSubscription(sub.id, {
					items: [{ price_id: yearly.id, quantity: 1 }],
					proration_behavior: ProrationBehavior.NONE,
				}),
				kit.internalAdapter.createSubscriptionItem({
					subscription_id: sub.id,
					price_id: yearly.id,
					quantity: 1,
				}),
				kit.internalAdapter.createSubscriptionItem({
					subscription_id: sub.id,
					price_id: monthly2.id,
					quantity: 2,
				}),
			]);
			expect(cadenceOutcomes.some((o) => o.status === "fulfilled")).toBe(true);

			const { rows: itemIntervals } = await kit.pool.query<{
				billing_interval: string;
			}>(
				`select distinct p.billing_interval
				 from subscription_items si
				 join prices p on p.id = si.price_id
				 where si.subscription_id = $1`,
				[stripPrefix(sub.id)],
			);
			expect(itemIntervals).toHaveLength(1);
		});

		test("randomized concurrent credit-note + direct-reversal chaos preserves VAT_PAYABLE >= 0 and ledger conservation across 10 trials", async () => {
			const rand = mulberry32(0xb111ca05);
			const context = makeContext();

			for (let trial = 0; trial < 10; trial += 1) {
				await kit.reset();
				seq += 1;
				const customer = await kit.internalAdapter.createCustomer({
					email: `chaos-vat-${seq}@example.com`,
					first_name: "Vat",
					phone_number: `+254715${String(100_000 + seq).slice(-6)}`,
				});
				const product = await kit.internalAdapter.createProduct({
					name: `Taxed ${seq}`,
					type: Product.SERVICE,
					active: true,
					tax: 16,
				});
				const basePrice = (4 + Math.floor(rand() * 20)) * 2_500;
				const price = await kit.internalAdapter.createPrice({
					product_id: product.id,
					unit_amount: basePrice,
					currency: Currency.KES,
					type: Price.ONE_TIME,
					pricing_model: "FLAT",
					active: true,
					tax_behavior: TaxBehavior.EXCLUSIVE,
				});
				const draft = await kit.internalAdapter.createInvoice({
					customer_id: customer.id,
					currency: Currency.KES,
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
					partial_payments: "allowed",
				});
				await kit.internalAdapter.createInvoiceItem({
					invoice_id: draft.id,
					price_id: price.id,
					description: "Taxable service",
					quantity: 1,
					unit_amount: basePrice,
					currency: Currency.KES,
				});
				const open = (await kit.internalAdapter.finalizeInvoice(
					stripPrefix(draft.id),
				))!;

				const pi1Amount = Math.max(
					100,
					Math.floor((open.amount_due * 0.6) / 100) * 100,
				);
				const pi2Amount = open.amount_due - pi1Amount;

				const payPart = async (amount: number, txRef: string) => {
					const pi = await kit.internalAdapter.createPaymentIntent({
						amount,
						currency: Currency.KES,
						customer_id: customer.id,
						invoice_id: open.id,
						provider: "daraja",
					});
					const paid =
						(await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
							pi.id,
							[PaymentIntentStatus.REQUIRES_CONFIRMATION],
							{
								status: PaymentIntentStatus.SUCCEEDED,
								provider_transaction_id: txRef,
								completed_at: new Date(),
							},
						))!;
					await runWithTransaction(
						kit.adapter,
						async () => {
							await postPaymentCapture(
								kit.adapter,
								kit.internalAdapter,
								context,
								paid,
							);
							await applySucceededPaymentToInvoice(kit.internalAdapter, paid, {
								apiVersion: DEFAULT_VERSION,
								requestId: `pay-${txRef}`,
								refundUnapplied: false,
								paymentRegistry: context.paymentRegistry,
							});
						},
						{ requireTransaction: true },
					);
					return paid;
				};

				const pi1 = await payPart(pi1Amount, `CHAOS_VAT_${trial}_1`);
				const pi2 = await payPart(pi2Amount, `CHAOS_VAT_${trial}_2`);

				const ops: Array<Promise<unknown>> = [];
				for (let k = 0; k < 4; k += 1) {
					const amt = 100 + Math.floor(rand() * Math.floor(open.total / 2));
					if (k % 2 === 0) {
						const targetPi = k === 0 ? pi1 : pi2;
						ops.push(
							recordExternalReversal(
								kit.internalAdapter,
								kit.adapter,
								{
									paymentIntentId: targetPi.id,
									amount: Math.min(amt, targetPi.amount),
									providerReference: `REV_${trial}_${k}`,
								},
								{
									apiVersion: DEFAULT_VERSION,
									requestId: `chaos-rev-${trial}-${k}`,
									paymentRegistry: context.paymentRegistry,
								},
							),
						);
					} else {
						ops.push(
							createCreditNote(
								kit.internalAdapter,
								kit.adapter,
								{
									invoice_id: open.id,
									outcome: CreditNoteOutcome.CUSTOMER_BALANCE,
									reason: CreditNoteReason.ORDER_CHANGE,
									amount: amt,
								},
								{
									apiVersion: DEFAULT_VERSION,
									requestId: `chaos-cn-${trial}-${k}`,
									audit: { actor_type: AuditActor.API },
								},
							),
						);
					}
				}
				await Promise.allSettled(ops);

				const { rows: vatRows } = await kit.pool.query<{
					direction: string;
					total: string;
				}>(
					`select direction, coalesce(sum(amount), 0)::text as total
					 from ledger_entries
					 where account = $1
					 group by direction`,
					[LedgerAccount.VAT_PAYABLE],
				);
				const vatCr = Number(
					vatRows.find((r) => r.direction === LedgerDirection.CREDIT)?.total ??
						0,
				);
				const vatDr = Number(
					vatRows.find((r) => r.direction === LedgerDirection.DEBIT)?.total ??
						0,
				);
				expect(vatCr - vatDr).toBeGreaterThanOrEqual(0);

				const { rows: refundRows } = await kit.pool.query<{ total: string }>(
					`select coalesce(sum(amount), 0)::text as total
					 from refunds where status = $1`,
					[RefundStatus.SUCCEEDED],
				);
				const { rows: cnRows } = await kit.pool.query<{ total: string }>(
					`select coalesce(sum(amount), 0)::text as total
					 from credit_notes where status = 'ISSUED'`,
				);
				const totalReturned =
					Number(refundRows[0]?.total ?? 0) + Number(cnRows[0]?.total ?? 0);
				expect(totalReturned).toBeLessThanOrEqual(open.total);
				expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
			}
		}, 60_000);
	},
);
