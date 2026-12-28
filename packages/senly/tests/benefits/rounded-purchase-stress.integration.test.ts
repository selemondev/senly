import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import {
	BenefitGrantStatus,
	BenefitType,
	LicenseKeyStatus,
	RefundStatus,
	UsageAggregation,
} from "@senly/shared";
import { describe, expect, test } from "vitest";

import { grantBenefitsForPurchase } from "@/core/benefits/grant-service";
import { stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { meterCreateSchema } from "@/core/schemas";
import {
	darajaRefundFixture,
	refundUnavailable,
} from "@/test-support/daraja-refund";

const mulberry32 = (seed: number) => {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
	};
};

describe.skipIf(refundUnavailable !== null)(
	"one-time purchases with rounded captures (real PostgreSQL)",
	() => {
		setDefaultTimeout(120_000);
		const pay = darajaRefundFixture();
		type Sale = Awaited<ReturnType<typeof pay>>;
		let sale: Sale;
		const reversals = new Map<string, number[]>();

		const seedCreditsBenefit = async () => {
			const suffix = randomUUID().slice(0, 8);
			const meter = await sale.ctx.internalAdapter.createMeter(
				meterCreateSchema.parse({
					name: `API calls ${suffix}`,
					slug: `api_calls_${suffix}`,
					event_name: `api.call.${suffix}`,
					aggregation: UsageAggregation.SUM,
					aggregation_property: "quantity",
					active: true,
				}),
			);
			return sale.ctx.internalAdapter.createBenefit({
				type: BenefitType.CREDITS,
				name: `100 credits ${suffix}`,
				slug: `credits-${suffix}`,
				properties: { meter_slug: meter.slug, units: 100 },
			});
		};

		const seedLicenseBenefit = () => {
			const suffix = randomUUID().slice(0, 8);
			return sale.ctx.internalAdapter.createBenefit({
				type: BenefitType.LICENSE_KEYS,
				name: `License ${suffix}`,
				slug: `license-${suffix}`,
				properties: {},
			});
		};

		const refundThroughProvider = async (
			paymentIntentId: string,
			amount?: number,
			{ failFirst = false } = {},
		) => {
			const refund = await sale.billing.refunds.create(
				{ payment_intent_id: paymentIntentId, amount },
				{ idempotencyKey: randomUUID() },
			);
			const { id } = refund;
			await sale.billing.refunds.process({ id });
			await sale.send(id);
			if (failFirst) {
				expect((await sale.answer(id, false)).status).toBe(RefundStatus.FAILED);
				await sale.billing.refunds.process({ id });
				await sale.send(id);
			}
			expect((await sale.answer(id, true)).status).toBe(RefundStatus.SUCCEEDED);
			const call = sale.calls.at(-1)!;
			const sent = reversals.get(call.TransactionID) ?? [];
			sent.push(call.Amount * 100);
			reversals.set(call.TransactionID, sent);
			return refund.amount;
		};

		const accountBalances = async () => {
			const { rows } = await sale.database.pool.query<{
				account: string;
				balance: string;
			}>(
				`select account,
				        sum(case when direction = 'DEBIT' then amount else -amount end)::text as balance
				   from ledger_entries where currency='KES'
				  group by account`,
			);
			return new Map(rows.map((row) => [row.account, Number(row.balance)]));
		};

		const grantedLicenseKeys = async (customerId: string) => {
			const { rows } = await sale.database.pool.query<{ key: string }>(
				"select key from license_keys where customer_id = $1 and status = $2",
				[stripPrefix(customerId), LicenseKeyStatus.GRANTED],
			);
			return rows.map((row) => row.key);
		};

		const creditedUnits = async (customerId: string) => {
			const { rows } = await sale.database.pool.query<{ total: string }>(
				"select coalesce(sum(amount), 0)::text as total from customer_meter_credits where customer_id = $1",
				[stripPrefix(customerId)],
			);
			return Number(rows[0]?.total ?? 0);
		};

		test("a full refund of a rounded purchase returns every shilling and reverses VAT and rounding", async () => {
			sale = await pay(10_050, 16);
			reversals.clear();
			const { intent, receipt, invoice } = sale;
			expect(invoice).toMatchObject({
				tax: 1608,
				total: 11700,
				currency: "KES",
			});
			expect(invoice.lines).toContainEqual(
				expect.objectContaining({ amount: 42, description: "Rounding" }),
			);

			await refundThroughProvider(intent.id, 5_000);
			await refundThroughProvider(intent.id);

			const sent = reversals.get(receipt) ?? [];
			expect(sent).toEqual([5_000, 6_700]);
			const balances = await accountBalances();
			expect({
				clearing: balances.get("PROVIDER_CLEARING") ?? 0,
				credits: balances.get("CREDITS_LIABILITY") ?? 0,
				vat: balances.get("VAT_PAYABLE") ?? 0,
				revenue: balances.get("REVENUE") ?? 0,
				rounding: balances.get("ROUNDING_DIFFERENCES") ?? 0,
			}).toEqual({ clearing: 0, credits: 0, vat: 0, revenue: 0, rounding: 0 });
			expect(await checkLedgerConservation(sale.ctx.adapter)).toEqual([]);
		});

		test("seeded random repeat purchases and refund sequences keep money, ledger and grants consistent", async () => {
			const random = mulberry32(20_261_011);
			const pick = (min: number, max: number) =>
				min + Math.floor(random() * (max - min + 1));
			const nets = Array.from({ length: 16 }, () => pick(100, 250_000));
			sale = await pay(nets[0]!, 16);
			reversals.clear();
			const customerId = sale.intent.customer_id;
			const license = await seedLicenseBenefit();
			const credits = await seedCreditsBenefit();

			const purchases: Array<{
				id: string;
				providerTransactionId: string;
				amount: number;
				refunded: number;
			}> = [];
			for (const [index, net] of nets.entries()) {
				const tax = Math.round((net * 16) / 100);
				const { intent, invoice, receipt } =
					index === 0 ? sale : await sale.purchase(net);
				const collected = Math.round((net + tax) / 100) * 100;
				expect(invoice).toMatchObject({
					currency: "KES",
					tax,
					total: collected,
				});
				expect(intent).toMatchObject({
					amount: collected,
					amount_received: collected,
				});
				await grantBenefitsForPurchase(sale.ctx, {
					customerId,
					benefitIds: [license.id, credits.id],
					paymentIntentId: intent.id,
				});
				purchases.push({
					id: intent.id,
					providerTransactionId: receipt,
					amount: collected,
					refunded: 0,
				});
			}

			for (const purchase of purchases) {
				const plan = pick(0, 3);
				if (plan === 1) {
					purchase.refunded += await refundThroughProvider(
						purchase.id,
						undefined,
						{ failFirst: random() < 0.3 },
					);
				} else if (plan >= 2) {
					const steps = pick(1, 3);
					for (let step = 0; step < steps; step += 1) {
						const left = purchase.amount - purchase.refunded;
						const wholeLeft = Math.floor(left / 100);
						if (wholeLeft < 1) break;
						const shillings = pick(1, Math.max(1, Math.floor(wholeLeft / 2)));
						purchase.refunded += await refundThroughProvider(
							purchase.id,
							shillings * 100,
							{ failFirst: random() < 0.2 },
						);
					}
					if (plan === 3 && purchase.refunded < purchase.amount) {
						purchase.refunded += await refundThroughProvider(purchase.id);
					}
				}
			}

			let collected = 0;
			let reversed = 0;
			for (const purchase of purchases) {
				const fully = purchase.refunded === purchase.amount;
				const cash = (
					reversals.get(purchase.providerTransactionId) ?? []
				).reduce((sum, amount) => sum + amount, 0);
				const quantized = purchase.amount;
				expect(purchase.refunded).toBeLessThanOrEqual(purchase.amount);
				expect(cash).toBeLessThanOrEqual(quantized);
				expect(cash === quantized).toBe(fully);
				collected += quantized;
				reversed += cash;
				const grants =
					await sale.ctx.internalAdapter.findBenefitGrantsByPaymentIntent(
						purchase.id,
					);
				expect(grants.map((grant) => grant.status)).toEqual(
					grants.map(() =>
						fully ? BenefitGrantStatus.REVOKED : BenefitGrantStatus.GRANTED,
					),
				);
				expect(grants).toHaveLength(2);
			}

			const live = purchases.filter(
				(purchase) => purchase.refunded < purchase.amount,
			);
			expect(await grantedLicenseKeys(customerId)).toHaveLength(live.length);
			expect(await creditedUnits(customerId)).toBe(100 * purchases.length);

			const balances = await accountBalances();
			expect(balances.get("PROVIDER_CLEARING") ?? 0).toBe(collected - reversed);
			expect(
				-(balances.get("REVENUE") ?? 0) -
					(balances.get("VAT_PAYABLE") ?? 0) -
					(balances.get("ROUNDING_DIFFERENCES") ?? 0),
			).toBe(
				purchases.reduce(
					(sum, purchase) => sum + purchase.amount - purchase.refunded,
					0,
				),
			);
			const { rows: vatLegs } = await sale.database.pool.query<{
				source_id: string;
				direction: string;
				amount: string;
			}>(
				"select source_id, direction, amount::text from ledger_entries where currency='KES' and account = 'VAT_PAYABLE'",
			);
			for (const purchase of purchases) {
				const sources = new Set([
					stripPrefix(purchase.id),
					...(
						await sale.ctx.internalAdapter.findRefundsByPaymentIntent(
							purchase.id,
						)
					).map((refund) => stripPrefix(refund.id)),
				]);
				const vatLeft = vatLegs
					.filter((leg) => sources.has(stripPrefix(leg.source_id)))
					.reduce(
						(sum, leg) =>
							sum + (leg.direction === "CREDIT" ? 1 : -1) * Number(leg.amount),
						0,
					);
				expect(vatLeft).toBeGreaterThanOrEqual(0);
				if (purchase.refunded === purchase.amount) expect(vatLeft).toBe(0);
			}
			expect(await checkLedgerConservation(sale.ctx.adapter)).toEqual([]);
		});
	},
);
