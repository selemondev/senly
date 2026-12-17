import { subscriptionLifecycle } from "@senly/machines";
import {
	AuditActor,
	CollectionMethod,
	Currency,
	Discount,
	DiscountDuration,
	InvoiceStatus,
	Price,
	Product,
	ProrationBehavior,
	SubscriptionStatus,
} from "@senly/shared";
import type { Job } from "bullmq";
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
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { quantizeToShillingMinorUnits } from "@/core/providers/daraja/money-scale";
import { createQueues } from "@/core/queue/queues/queue.config";
import { handlePaymentCallbackDurable } from "@/core/queue/workers/payments";
import {
	handleSubscriptionDunning,
	handleSubscriptionRenewal,
	handleSubscriptionTrialEnd,
} from "@/core/queue/workers/subscriptions";
import {
	discountCreateRequestSchema,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
import { addBillingPeriods } from "@/core/subscriptions/billing-period";
import { resumeSubscriptionInTransaction } from "@/core/subscriptions/resume";
import { DEFAULT_DUNNING_CONFIG } from "@/core/subscriptions/retry-policy";
import type { PaymentContext } from "@/core/types/context";
import type {
	InternalQueues,
	SubscriptionJobData,
} from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

const skip = integrationUnavailableReason();
const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const SIMULATED_MONTHS = 26;
const SEEDS = [11, 23, 37, 59, 61, 73];

const mulberry32 = (seed: number) => {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let value = state;
		value = Math.imul(value ^ (value >>> 15), value | 1);
		value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
		return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
	};
};

const allowedTransitions = new Set(
	subscriptionLifecycle
		.graph()
		.states.flatMap((state) =>
			state.on.map((edge) => `${state.status}->${edge.target}`),
		),
);

const addUtcMonths = (from: Date, months: number) => {
	const target = new Date(
		Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + months, 1),
	);
	const lastDay = new Date(
		Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
	).getUTCDate();
	target.setUTCDate(Math.min(from.getUTCDate(), lastDay));
	target.setUTCHours(
		from.getUTCHours(),
		from.getUTCMinutes(),
		from.getUTCSeconds(),
		from.getUTCMilliseconds(),
	);
	return target;
};

type PlanPrice = { id: string; unit: number; tax: number };

type DiscountRule = {
	id: string;
	type: Discount;
	value: number;
	duration: DiscountDuration;
	months: number;
};

type InvoiceRow = {
	id: string;
	status: string;
	subtotal: number;
	discount: number;
	tax: number;
	total: number;
	amount_paid: number;
	amount_due: number;
	period_start: Date | null;
	period_end: Date | null;
	description: string | null;
	created_at: Date;
};

type LineRow = {
	invoice_id: string;
	price_id: string | null;
	description: string;
	quantity: number;
	amount: number;
	discount_amount: number;
	tax_amount: number;
};

type SubscriptionRow = {
	status: string;
	current_period_start: Date;
	current_period_end: Date;
	billing_cycle_anchor: Date;
	pending_proration_adjustment: number;
	pending_proration_tax: number;
	cancel_at_period_end: boolean;
	billing_time_zone: string;
};

describe.skipIf(skip !== null)(
	"subscription lifecycle simulation over two years (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			redis = await createTestRedis();
			queues = createQueues({
				connection: redis.connection,
				prefix: `test-sub-sim-${Math.trunc(process.hrtime()[1]).toString(36)}`,
			});
			context = partialFake<PaymentContext>({
				options: partialFake<PaymentContext["options"]>({
					version: DEFAULT_VERSION,
				}),
				dunning: DEFAULT_DUNNING_CONFIG,
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: queues,
				paymentRegistry: createTestPaymentRegistry(),
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				logger: partialFake<PaymentContext["logger"]>({
					info: () => {},
					warn: () => {},
					error: () => {},
				}),
			});
		}, 120_000);

		afterAll(async () => {
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await redis?.teardown();
			await kit?.teardown();
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		const runSimulation = async (seed: number) => {
			const rand = mulberry32(seed);
			const pick = <T>(values: readonly T[]): T =>
				values[Math.floor(rand() * values.length)]!;
			const trace: string[] = [];

			let now = new Date(
				Date.UTC(
					2025,
					Math.floor(rand() * 12),
					1 + Math.floor(rand() * 31),
					Math.floor(rand() * 24),
					Math.floor(rand() * 60),
				),
			);
			vi.useFakeTimers({ toFake: ["Date"] });
			vi.setSystemTime(now);
			const moveTo = (at: Date) => {
				if (at.getTime() > now.getTime()) {
					now = at;
					vi.setSystemTime(now);
				}
			};

			const customer = await kit.internalAdapter.createCustomer({
				email: `sim-${seed}-${Date.now()}@example.com`,
				first_name: "Njeri",
				phone_number: `+2547${String(seed).padStart(8, "0")}`,
			});
			const method = await kit.internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				payer: {
					type: "phone",
					value: customer.phone_number ?? "+254700000000",
				},
				provider: "DARAJA",
			});
			const collection =
				Math.floor(seed / 2) % 2 === 0
					? CollectionMethod.SEND_INVOICE
					: CollectionMethod.CHARGE_AUTOMATICALLY;
			const wholeShillings =
				collection === CollectionMethod.CHARGE_AUTOMATICALLY;
			const prices: PlanPrice[] = [];
			for (const listed of [9_999, 25_000, 49_950]) {
				const unit = wholeShillings ? Math.round(listed / 100) * 100 : listed;
				const drawnTax = pick([0, 0, 16, 8]);
				const tax = wholeShillings ? 0 : drawnTax;
				const product = await kit.internalAdapter.createProduct(
					productCreateRequestSchema.parse({
						name: `Sim ${seed} ${listed}`,
						type: Product.SERVICE,
						tax: tax > 0 ? tax : undefined,
					}),
				);
				const price = await kit.internalAdapter.createPrice(
					priceCreateSchema.parse({
						product_id: product.id,
						unit_amount: unit,
						currency: Currency.KES,
						type: Price.RECURRING,
						billing_interval: "MONTH",
						billing_interval_count: 1,
					}),
				);
				prices.push({ id: stripPrefix(price.id), unit, tax });
			}

			let discount: DiscountRule | null = null;
			const discountKind = pick([
				"none",
				DiscountDuration.ONCE,
				DiscountDuration.REPEATING,
				DiscountDuration.FOREVER,
			] as const);
			if (discountKind !== "none") {
				const type = pick([Discount.PERCENTAGE, Discount.FIXED_AMOUNT]);
				const value =
					type === Discount.PERCENTAGE
						? pick(wholeShillings ? [10, 50, 100] : [10, 25, 33, 50, 100])
						: pick(
								wholeShillings
									? [1_000, 7_700, 30_000]
									: [1_000, 7_777, 30_000],
							);
				const months = pick([1, 3, 7]);
				const duration = discountKind;
				const created = await kit.internalAdapter.createDiscount(
					discountCreateRequestSchema.parse({
						code: `SIM${seed}${Date.now()}`,
						type,
						...(type === Discount.PERCENTAGE
							? { percent_off: value }
							: { amount_off: value, currency: Currency.KES }),
						minimum_amount: 0,
						maximum_discount_amount: 0,
						duration,
						duration_in_months:
							duration === DiscountDuration.REPEATING ? months : undefined,
						applies_to_all_products: true,
						applies_to_all_prices: true,
					}),
				);
				discount = {
					id: stripPrefix(created.id),
					type,
					value,
					duration,
					months,
				};
			}

			rand();
			const trialDays = pick([0, 0, 0, 7, 14]);
			let plan = { price: pick(prices), quantity: 1 + Math.floor(rand() * 3) };
			trace.push(
				`seed=${seed} start=${now.toISOString()} ${collection} trial=${trialDays} discount=${JSON.stringify(discount)} plan=${plan.price.unit}x${plan.quantity}`,
			);

			const created = await kit.internalAdapter.createSubscription({
				customer_id: stripPrefix(customer.id),
				payment_method_id:
					collection === CollectionMethod.CHARGE_AUTOMATICALLY
						? stripPrefix(method.id)
						: undefined,
				items: [{ price_id: plan.price.id, quantity: plan.quantity }],
				collection_method: collection,
				days_until_due:
					collection === CollectionMethod.SEND_INVOICE ? 7 : undefined,
				cancel_at_period_end: false,
				discount_id: discount?.id,
				trial_period_days: trialDays > 0 ? trialDays : undefined,
			});
			const subscriptionId = created.id;
			const rawId = stripPrefix(subscriptionId);
			const startedAt = new Date(now);
			let expectedProrationGross = 0;
			const restartStarts = new Set<number>();
			const statuses: string[] = [created.status];
			let jobSeq = 0;

			const row = async () => {
				const { rows } = await kit.pool.query<SubscriptionRow>(
					`select status, current_period_start, current_period_end, billing_cycle_anchor,
					        pending_proration_adjustment::int as pending_proration_adjustment,
					        pending_proration_tax::int as pending_proration_tax, cancel_at_period_end,
					        billing_time_zone
					   from subscriptions where id = $1`,
					[rawId],
				);
				return rows[0]!;
			};

			const invoices = async () => {
				const { rows } = await kit.pool.query<InvoiceRow>(
					`select id, status, subtotal::int, discount::int, tax::int, total::int, amount_paid::int, amount_due::int,
					        period_start, period_end, description, created_at
					   from invoices where subscription_id = $1 order by created_at, number`,
					[rawId],
				);
				return rows;
			};

			const lines = async () => {
				const { rows } = await kit.pool.query<LineRow>(
					`select l.invoice_id, l.price_id, l.description, l.quantity::int, l.amount::int, l.discount_amount::int, l.tax_amount::int
					   from invoice_line_items l join invoices i on i.id = l.invoice_id
					  where i.subscription_id = $1`,
					[rawId],
				);
				return rows;
			};

			const recordStatus = async () => {
				const status = (await row()).status;
				if (statuses.at(-1) !== status) statuses.push(status);
			};

			const job = (data: SubscriptionJobData) => {
				jobSeq += 1;
				// SAFETY: the subscription handlers read only the job id and data.
				return {
					id: `sim-${seed}-${jobSeq}`,
					data,
				} as Job<SubscriptionJobData>;
			};

			const pay = async (invoiceId: string, resultCode: number) => {
				const invoice = await kit.internalAdapter.findInvoiceById(invoiceId);
				if (
					!invoice ||
					(invoice.status !== InvoiceStatus.OPEN &&
						invoice.status !== InvoiceStatus.UNCOLLECTIBLE)
				) {
					return;
				}
				await kit.pool.query(
					"update payment_intents set status = 'CANCELED', canceled_at = now() where invoice_id = $1 and status in ('REQUIRES_CONFIRMATION', 'REQUIRES_ACTION')",
					[stripPrefix(invoice.id)],
				);
				const { rows: stuck } = await kit.pool.query(
					"select id, status, amount, created_at from payment_intents where invoice_id = $1",
					[stripPrefix(invoice.id)],
				);
				if (stuck.some((entry) => entry.status === "PROCESSING")) {
					throw new Error(
						`processing intent left on ${invoice.number} ${JSON.stringify(stuck)}\n${trace.join("\n")}`,
					);
				}
				const intent = await kit.internalAdapter.createPaymentIntent(
					{
						amount: invoice.amount_due,
						currency: Currency.KES,
						phone_number: invoice.customer_phone ?? "+254700000000",
						customer_id: invoice.customer_id,
						provider: "DARAJA",
						invoice_id: invoice.id,
						subscription_id: invoice.subscription_id ?? undefined,
					},
					{ receivedPayment: true },
				);
				const intentId = stripPrefix(intent.id);
				const confirmed = await kit.internalAdapter.confirmPaymentIntent(
					intent.id,
				);
				if (!confirmed) {
					throw new Error(
						`invoice ${invoice.number} in ${invoice.status} refused a payment`,
					);
				}
				await kit.pool.query(
					"update invoices set payment_intent_id = $2 where id = $1",
					[stripPrefix(invoice.id), intentId],
				);
				await handlePaymentCallbackDurable(
					{
						provider: "DARAJA",
						provider_account_id: "600000",
						payment_intent_id: intentId,
						provider_transaction_id: `ws_CO_${intentId}`,
						provider_event_id: `EVT_${intentId}`,
						provider_event_payload_hash: `hash_${intentId}`,
						result_code: resultCode,
						result_description: resultCode === 0 ? "Success" : "Cancelled",
						amount: quantizeToShillingMinorUnits(invoice.amount_due),
					},
					context,
					kit.internalAdapter,
					kit.adapter,
					DEFAULT_VERSION,
				);
				trace.push(
					`${now.toISOString()} pay ${invoice.number} ${invoice.amount_due} -> ${resultCode === 0 ? "ok" : "failed"}`,
				);
			};

			const settle = async (failureRate: number) => {
				for (const invoice of await invoices()) {
					if (invoice.status === InvoiceStatus.DRAFT) {
						await kit.internalAdapter.finalizeInvoice(invoice.id);
					}
				}
				for (const invoice of await invoices()) {
					if (invoice.status !== InvoiceStatus.OPEN) continue;
					const fails =
						collection === CollectionMethod.CHARGE_AUTOMATICALLY &&
						rand() < failureRate;
					await pay(invoice.id, fails ? 1032 : 0);
				}
				await recordStatus();
			};

			const firstDiscountedPeriodStart = async () => {
				const { rows } = await kit.pool.query<{ period_start: Date }>(
					`select i.period_start from discount_redemptions r join invoices i on i.id = r.invoice_id
					  where r.subscription_id = $1 order by r.created_at limit 1`,
					[rawId],
				);
				return rows[0]?.period_start ?? null;
			};

			const discountFor = (base: number) => {
				if (!discount || base <= 0) return 0;
				const raw =
					discount.type === Discount.PERCENTAGE
						? Math.floor((base * discount.value) / 100)
						: discount.value;
				return Math.max(0, Math.min(raw, base));
			};

			const covers = (first: Date | null, periodStart: Date) => {
				if (!discount) return false;
				if (!first) return true;
				if (discount.duration === DiscountDuration.FOREVER) return true;
				if (discount.duration === DiscountDuration.REPEATING) {
					return (
						periodStart.getTime() <
						addUtcMonths(first, discount.months).getTime()
					);
				}
				return periodStart.getTime() <= first.getTime();
			};

			const expectedProration = async (
				before: { price: PlanPrice; quantity: number },
				after: { price: PlanPrice; quantity: number },
			) => {
				const sub = await row();
				const first = await firstDiscountedPeriodStart();
				const applies =
					first !== null && covers(first, sub.current_period_start);
				const net = (side: { price: PlanPrice; quantity: number }) => {
					const amount = side.price.unit * side.quantity;
					return amount - (applies ? discountFor(amount) : 0);
				};
				const startMs = sub.current_period_start.getTime();
				const endMs = sub.current_period_end.getTime();
				const ratio = Math.min(
					1,
					Math.max(0, (endMs - now.getTime()) / (endMs - startMs)),
				);
				const byRate = new Map<number, number>();
				byRate.set(
					before.price.tax,
					(byRate.get(before.price.tax) ?? 0) - net(before),
				);
				byRate.set(
					after.price.tax,
					(byRate.get(after.price.tax) ?? 0) + net(after),
				);
				let gross = 0;
				for (const [rate, delta] of byRate) {
					const amount =
						Math.sign(delta * ratio) * Math.round(Math.abs(delta * ratio));
					gross +=
						amount +
						(rate > 0
							? Math.sign(amount) * Math.round((Math.abs(amount) * rate) / 100)
							: 0);
				}
				return gross;
			};

			const audit = async (label: string) => {
				const sub = await row();
				const allInvoices = await invoices();
				const allLines = await lines();
				const context = `${label}\n${trace.join("\n")}`;
				const linesOf = (invoiceId: string) =>
					allLines.filter((line) => line.invoice_id === invoiceId);

				for (const invoice of allInvoices) {
					const own = linesOf(invoice.id);
					const sum = (key: "amount" | "discount_amount" | "tax_amount") =>
						own.reduce((total, line) => total + line[key], 0);
					expect(
						{
							subtotal: invoice.subtotal,
							discount: invoice.discount,
							tax: invoice.tax,
							total: invoice.total,
						},
						`${context}\ninvoice ${invoice.id} header`,
					).toEqual({
						subtotal: sum("amount"),
						discount: sum("discount_amount"),
						tax: sum("tax_amount"),
						total: sum("amount") - sum("discount_amount") + sum("tax_amount"),
					});
					expect(
						invoice.amount_due,
						`${context}\namount_due`,
					).toBeGreaterThanOrEqual(0);
					if (invoice.status === InvoiceStatus.PAID) {
						expect(invoice.amount_paid, `${context}\npaid`).toBe(invoice.total);
					} else if (invoice.status !== InvoiceStatus.VOID) {
						expect(invoice.amount_due, `${context}\ndue`).toBe(
							invoice.total - invoice.amount_paid,
						);
					}
					const scaledByRate = new Map<number, number>();
					const taxByRate = new Map<number, number>();
					for (const line of own) {
						if (!line.price_id) continue;
						const price = prices.find((entry) => entry.id === line.price_id)!;
						expect(line.amount, `${context}\nline amount`).toBe(
							price.unit * line.quantity,
						);
						const scaled = (line.amount - line.discount_amount) * price.tax;
						expect(
							Math.abs(line.tax_amount * 100 - scaled),
							`${context}\nline tax`,
						).toBeLessThan(100);
						scaledByRate.set(
							price.tax,
							(scaledByRate.get(price.tax) ?? 0) + scaled,
						);
						taxByRate.set(
							price.tax,
							(taxByRate.get(price.tax) ?? 0) + line.tax_amount,
						);
					}
					for (const [rate, scaled] of scaledByRate) {
						expect(taxByRate.get(rate), `${context}\ninvoice tax`).toBe(
							Math.sign(scaled) * Math.round(Math.abs(scaled) / 100),
						);
					}
				}

				const cycle = allInvoices.filter(
					(invoice) =>
						invoice.status !== InvoiceStatus.VOID &&
						invoice.period_start !== null &&
						linesOf(invoice.id).some((line) => line.price_id !== null),
				);
				const starts = cycle.map((invoice) => invoice.period_start!.getTime());
				expect(
					new Set(starts).size,
					`${context}\nduplicate cycle invoice`,
				).toBe(starts.length);
				const ordered = [...cycle].sort(
					(left, right) =>
						left.period_start!.getTime() - right.period_start!.getTime(),
				);
				const first = await firstDiscountedPeriodStart();
				ordered.forEach((invoice, index) => {
					const previous = ordered[index - 1];
					if (previous && !restartStarts.has(invoice.period_start!.getTime())) {
						expect(
							invoice.period_start!.toISOString(),
							`${context}\ncycle gap after ${previous.id}`,
						).toBe(previous.period_end!.toISOString());
					}
					const base = linesOf(invoice.id)
						.filter((line) => line.price_id !== null)
						.reduce((total, line) => total + line.amount, 0);
					expect(
						invoice.discount,
						`${context}\ncycle discount ${invoice.period_start!.toISOString()}`,
					).toBe(covers(first, invoice.period_start!) ? discountFor(base) : 0);
				});

				if (
					sub.status !== SubscriptionStatus.TRIALING &&
					sub.status !== SubscriptionStatus.CANCELED
				) {
					let periods = 1;
					while (
						addBillingPeriods(
							sub.billing_cycle_anchor,
							"MONTH",
							1,
							sub.billing_time_zone,
							periods,
						) < sub.current_period_end &&
						periods < 60
					) {
						periods += 1;
					}
					expect(
						{
							start: sub.current_period_start.toISOString(),
							end: sub.current_period_end.toISOString(),
						},
						`${context}\nperiod off the anchor ${sub.billing_cycle_anchor.toISOString()}`,
					).toEqual({
						start: addBillingPeriods(
							sub.billing_cycle_anchor,
							"MONTH",
							1,
							sub.billing_time_zone,
							periods - 1,
						).toISOString(),
						end: addBillingPeriods(
							sub.billing_cycle_anchor,
							"MONTH",
							1,
							sub.billing_time_zone,
							periods,
						).toISOString(),
					});
				}

				const resumeLines = allLines.filter((line) =>
					line.description.includes("on resume"),
				);
				expect(
					resumeLines,
					`${context}\nresume re-billed a billed period`,
				).toEqual([]);
				const prorationGross = allLines
					.filter(
						(line) =>
							line.price_id === null &&
							allInvoices.find((invoice) => invoice.id === line.invoice_id)
								?.status !== InvoiceStatus.VOID,
					)
					.reduce((total, line) => total + line.amount + line.tax_amount, 0);
				expect(
					prorationGross +
						sub.pending_proration_adjustment +
						sub.pending_proration_tax,
					`${context}\nproration conservation`,
				).toBe(expectedProrationGross);

				for (const [index, status] of statuses.entries()) {
					if (index === 0) continue;
					const pair = `${statuses[index - 1]}->${status}`;
					expect(
						allowedTransitions.has(pair),
						`${context}\nillegal transition ${pair}`,
					).toBe(true);
				}
			};

			const changePlan = async (
				next: { price: PlanPrice; quantity: number },
				behavior: ProrationBehavior,
			) => {
				const sub = await row();
				const prorates =
					sub.status === SubscriptionStatus.ACTIVE &&
					behavior !== ProrationBehavior.NONE;
				const expected = prorates ? await expectedProration(plan, next) : 0;
				if (next.price.id === plan.price.id && rand() < 0.5) {
					const [item] =
						await kit.internalAdapter.findSubscriptionItemsBySubscription(
							rawId,
						);
					await kit.internalAdapter.updateSubscriptionItem(
						stripPrefix(item!.id),
						{
							quantity: next.quantity,
							proration_behavior: behavior,
						},
					);
				} else {
					await kit.internalAdapter.updateSubscription(rawId, {
						items: [{ price_id: next.price.id, quantity: next.quantity }],
						proration_behavior: behavior,
					});
				}
				expectedProrationGross += expected;
				trace.push(
					`${now.toISOString()} change ${plan.price.unit}x${plan.quantity} -> ${next.price.unit}x${next.quantity} ${behavior} expected=${expected}`,
				);
				plan = next;
			};

			const cancelNow = async () => {
				await kit.internalAdapter.cancelSubscription(rawId, {
					cancel_at_period_end: false,
					prorate: false,
				});
				trace.push(`${now.toISOString()} cancel now`);
			};

			if (
				collection === CollectionMethod.CHARGE_AUTOMATICALLY &&
				trialDays === 0
			) {
				await settle(0);
			}
			await audit("created");

			const horizon = addUtcMonths(startedAt, SIMULATED_MONTHS).getTime();
			const cancelsFrom = addUtcMonths(startedAt, 24);
			let steps = 0;
			while (now.getTime() < horizon && steps < 80) {
				steps += 1;
				let sub = await row();
				if (sub.status === SubscriptionStatus.CANCELED) break;
				const startMs = Math.max(
					sub.current_period_start.getTime(),
					now.getTime(),
				);
				const endMs = sub.current_period_end.getTime();

				if (sub.status === SubscriptionStatus.ACTIVE && endMs > startMs) {
					const actions = Math.floor(rand() * 3);
					let fraction = 0.05;
					for (let index = 0; index < actions; index += 1) {
						fraction += rand() * (0.9 - fraction);
						moveTo(
							new Date(startMs + Math.floor((endMs - startMs) * fraction)),
						);
						sub = await row();
						if (sub.status !== SubscriptionStatus.ACTIVE) break;
						const action = pick([
							"price",
							"price",
							"quantity",
							"quantity",
							"pause",
							"cancel_at_period_end",
							"cancel_now",
							"none",
						]);
						const requested = pick([
							ProrationBehavior.NONE,
							ProrationBehavior.CREATE_PRORATIONS,
							ProrationBehavior.ALWAYS_INVOICE,
						]);
						const behavior = wholeShillings
							? ProrationBehavior.NONE
							: requested;
						if (action === "price") {
							await changePlan(
								{ price: pick(prices), quantity: plan.quantity },
								behavior,
							);
						} else if (action === "quantity") {
							await changePlan(
								{ price: plan.price, quantity: 1 + Math.floor(rand() * 5) },
								behavior,
							);
						} else if (action === "pause") {
							await kit.internalAdapter.pauseSubscription(rawId);
							trace.push(`${now.toISOString()} pause`);
							await recordStatus();
							if (rand() < 0.5) {
								moveTo(
									new Date(
										now.getTime() +
											Math.floor((endMs - now.getTime()) * rand()),
									),
								);
								await resumeSubscriptionInTransaction(
									kit.internalAdapter,
									rawId,
									pick([
										ProrationBehavior.NONE,
										ProrationBehavior.ALWAYS_INVOICE,
									]),
									{
										apiVersion: DEFAULT_VERSION,
										audit: { actor_type: AuditActor.SYSTEM },
									},
								);
								trace.push(`${now.toISOString()} resume mid-period`);
								await recordStatus();
							}
							break;
						} else if (
							action === "cancel_at_period_end" &&
							now >= cancelsFrom
						) {
							await kit.internalAdapter.cancelSubscription(rawId, {
								cancel_at_period_end: true,
								prorate: false,
							});
							trace.push(`${now.toISOString()} cancel at period end`);
						} else if (action === "cancel_now" && now >= cancelsFrom) {
							await cancelNow();
							await recordStatus();
							break;
						}
						await settle(0.1);
						await audit(`after ${action}`);
					}
				}

				sub = await row();
				if (sub.status === SubscriptionStatus.CANCELED) break;
				moveTo(new Date(sub.current_period_end.getTime() + MINUTE_MS));

				if (sub.status === SubscriptionStatus.TRIALING) {
					await handleSubscriptionTrialEnd(
						context,
						job({
							type: "trial_end",
							data: { subscription_id: subscriptionId },
						}),
						kit.internalAdapter,
						queues,
						kit.adapter,
						DEFAULT_VERSION,
					);
					trace.push(`${now.toISOString()} trial end`);
				} else if (sub.status === SubscriptionStatus.ACTIVE) {
					const renewal = job({
						type: "renewal",
						data: {
							subscription_id: subscriptionId,
							period_end: sub.current_period_end.toISOString(),
						},
					});
					await handleSubscriptionRenewal(
						context,
						renewal,
						kit.internalAdapter,
						queues,
						kit.adapter,
						DEFAULT_VERSION,
					);
					if (rand() < 0.3) {
						await handleSubscriptionRenewal(
							context,
							renewal,
							kit.internalAdapter,
							queues,
							kit.adapter,
							DEFAULT_VERSION,
						);
					}
					trace.push(
						`${now.toISOString()} renewal of ${sub.current_period_end.toISOString()}`,
					);
				} else if (sub.status === SubscriptionStatus.PAUSED) {
					moveTo(new Date(now.getTime() + Math.floor(rand() * 40) * DAY_MS));
					const resumed = await resumeSubscriptionInTransaction(
						kit.internalAdapter,
						rawId,
						ProrationBehavior.NONE,
						{
							apiVersion: DEFAULT_VERSION,
							audit: { actor_type: AuditActor.SYSTEM },
						},
					);
					if (
						resumed?.periodRestarted &&
						resumed.subscription.current_period_start
					) {
						restartStarts.add(resumed.subscription.current_period_start * 1000);
					}
					trace.push(
						`${now.toISOString()} resume after period end restarted=${resumed?.periodRestarted}`,
					);
				} else if (sub.status === SubscriptionStatus.PAST_DUE) {
					const [open] = (await invoices()).filter(
						(invoice) => invoice.status === InvoiceStatus.OPEN,
					);
					if (open && rand() < 0.6) {
						await pay(open.id, 0);
					} else if (open) {
						await kit.internalAdapter.updateInvoicePaymentAttempt(open.id, {
							attempt_count: 4,
						});
						await handleSubscriptionDunning(
							context,
							job({
								type: "dunning",
								data: {
									subscription_id: subscriptionId,
									invoice_id: open.id,
									attempt: 5,
									max_attempts: 4,
								},
							}),
							kit.internalAdapter,
							queues,
							kit.adapter,
							DEFAULT_VERSION,
						);
						trace.push(`${now.toISOString()} dunning exhausted`);
					}
				} else if (sub.status === SubscriptionStatus.UNPAID) {
					const payable = (await invoices()).filter(
						(invoice) =>
							invoice.status === InvoiceStatus.OPEN ||
							invoice.status === InvoiceStatus.UNCOLLECTIBLE,
					);
					if (now < cancelsFrom || rand() < 0.5) {
						for (const invoice of payable) await pay(invoice.id, 0);
					} else {
						await cancelNow();
					}
				}
				await recordStatus();
				await settle(0.15);
				await audit(`step ${steps}`);
			}

			expect(
				await checkLedgerConservation(kit.adapter),
				trace.join("\n"),
			).toEqual([]);
			vi.useRealTimers();
			return {
				steps,
				statuses,
				months: (now.getTime() - startedAt.getTime()) / (30 * DAY_MS),
			};
		};

		const visited = new Set<string>();
		let fullRuns = 0;

		test.each(SEEDS)(
			"seed %i keeps invoices, periods, discounts and prorations consistent",
			async (seed) => {
				const result = await runSimulation(seed);
				for (const status of result.statuses) visited.add(status);
				if (result.months >= 24) fullRuns += 1;
			},
			120_000,
		);

		test("the seeds walk every subscription status over at least two years", () => {
			expect([...visited].sort()).toEqual(
				[
					SubscriptionStatus.ACTIVE,
					SubscriptionStatus.CANCELED,
					SubscriptionStatus.INCOMPLETE,
					SubscriptionStatus.PAST_DUE,
					SubscriptionStatus.PAUSED,
					SubscriptionStatus.TRIALING,
					SubscriptionStatus.UNPAID,
				].sort(),
			);
			expect(fullRuns).toBe(SEEDS.length);
		});
	},
);
