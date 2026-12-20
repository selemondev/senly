import { InvoiceStatus } from "@senly/shared";

import { now, realClock } from "@/core/context/clock";
import type {
	DiscountFirstApplied,
	InvoicePricingLine,
} from "@/core/db/adapters/internal/adapter-types";
import {
	type LineDiscount,
	lineDiscountAmounts,
} from "@/core/db/adapters/internal/billing-thresholds";
import type { BaseHelpers } from "@/core/db/adapters/internal/helpers/base";
import {
	discountableSubtotal,
	discountCoversPeriod,
} from "@/core/db/adapters/internal/invoice-pricing";
import { resolveDiscountApplicability } from "@/core/discounts/applicability";
import { discountAvailability } from "@/core/discounts/availability";
import {
	applyResolvedDiscountAmounts,
	requireDiscountAmountsIn,
} from "@/core/discounts/currency-options";
import {
	type DiscountStackCandidate,
	stackDiscounts,
} from "@/core/discounts/stack";
import { subscriptionDiscountIds } from "@/core/discounts/stored-stack";
import { countDiscountTrialHolders } from "@/core/discounts/trial-holds";
import type {
	DbDiscount,
	DbInvoice,
	DbPrice,
	DbSubscription,
} from "@/core/types/db/schema/db";

export const createDiscountsHelpers = (ctx: BaseHelpers) => {
	const {
		adapter,
		count,
		create,
		discountStacking,
		findAll,
		findMany,
		findOne,
		update,
	} = ctx;

	const firstDiscountApplication = async (
		subscriptionId: string,
		discountId: string,
	): Promise<DiscountFirstApplied | null> => {
		const [redemption] = await findMany(
			"discount_redemptions",
			[
				{ field: "subscription_id", value: subscriptionId },
				{ field: "discount_id", value: discountId },
			],
			{ sortBy: { field: "created_at", direction: "asc" }, limit: 1 },
		);
		if (!redemption) return null;
		const invoice = redemption.invoice_id
			? await findOne("invoices", [
					{ field: "id", value: redemption.invoice_id },
				])
			: null;
		const redeemedAt = { at: redemption.created_at, periodStart: false };
		if (!invoice?.period_start) return redeemedAt;
		return (await invoiceCarriesDiscount(invoice.id, discountId))
			? { at: invoice.period_start, periodStart: true }
			: redeemedAt;
	};

	const invoiceCarriesDiscount = async (
		invoiceId: string,
		discountId: string,
	): Promise<boolean> =>
		(await count("invoice_line_items", [
			{ field: "invoice_id", value: invoiceId },
			{ field: "discount_id", value: discountId },
		])) > 0;

	const discountAppliedOnLiveInvoice = async (
		subscriptionId: string,
		discountId: string,
	): Promise<boolean> => {
		const redemptions = await findMany("discount_redemptions", [
			{ field: "subscription_id", value: subscriptionId },
			{ field: "discount_id", value: discountId },
		]);
		if (redemptions.some((redemption) => !redemption.invoice_id)) return true;
		const linkedInvoiceIds = redemptions.flatMap((redemption) =>
			redemption.invoice_id ? [redemption.invoice_id] : [],
		);
		if (
			linkedInvoiceIds.length > 0 &&
			(await count("invoices", [
				{ field: "id", value: linkedInvoiceIds, operator: "in" },
				{ field: "status", value: InvoiceStatus.VOID, operator: "ne" },
			])) > 0
		) {
			return true;
		}
		const invoices = await findAll("invoices", [
			{ field: "subscription_id", value: subscriptionId },
			{ field: "status", value: InvoiceStatus.VOID, operator: "ne" },
			{ field: "discount", value: 0, operator: "gt" },
		]);
		if (invoices.length === 0) return false;
		const lines = await findAll("invoice_line_items", [
			{
				field: "invoice_id",
				value: invoices.map((invoice) => invoice.id),
				operator: "in",
			},
			{ field: "discount_amount", value: 0, operator: "gt" },
		]);
		return lines.some(
			(line) =>
				line.discount_id === discountId ||
				lineDiscountAmounts(line).some(
					(entry) => entry.discount_id === discountId,
				),
		);
	};

	const canRedeemDiscount = async (
		discount: DbDiscount,
		customerId: string,
		base: number,
		exceptSubscriptionId?: string | null,
	): Promise<boolean> => {
		const at = now();
		if (discountAvailability(discount, at) !== "available") return false;
		if (base < (discount.minimum_amount ?? 0)) return false;

		await update("discounts", [{ field: "id", value: discount.id }], {
			updated_at: realClock.now(),
		});

		const heldInTrial = await countDiscountTrialHolders(adapter, discount.id, {
			exceptSubscriptionId,
		});
		if (
			discount.max_uses !== null &&
			discountAvailability(
				discount,
				at,
				(await count("discount_redemptions", [
					{ field: "discount_id", value: discount.id },
				])) + heldInTrial,
			) === "used_up"
		) {
			return false;
		}
		const customerTrialHolds = await countDiscountTrialHolders(
			adapter,
			discount.id,
			{ customerId, exceptSubscriptionId },
		);
		return !(
			discount.max_uses_per_customer !== null &&
			(await count("discount_redemptions", [
				{ field: "discount_id", value: discount.id },
				{ field: "customer_id", value: customerId },
			])) +
				customerTrialHolds >=
				discount.max_uses_per_customer
		);
	};

	const discountEligibility = async (
		discount: DbDiscount,
		customerId: string,
		prices: readonly (DbPrice | undefined)[],
		firstApplication: boolean,
	): Promise<boolean[] | null> => {
		const priced = prices.flatMap((price, index) =>
			price ? [{ index, price }] : [],
		);
		const applicability = await resolveDiscountApplicability(adapter, {
			discount_id: discount.id,
			customer_id: customerId,
			items: priced.map(({ price }) => ({
				price_id: price.id,
				product_id: price.product_id,
			})),
			include_deleted: discount.deleted,
		});
		if (
			!applicability.applicable &&
			(firstApplication || applicability.code === "DISCOUNT_NOT_FOUND")
		) {
			return null;
		}
		const eligible = prices.map(() => false);
		priced.forEach(({ index }, position) => {
			eligible[index] = applicability.eligible[position] ?? false;
		});
		return eligible;
	};

	const resolveInvoiceDiscounts = async (
		subscription: DbSubscription,
		periodStart: Date,
		lines: readonly InvoicePricingLine[],
		prices: readonly (DbPrice | undefined)[],
		allowanceOf?: (discount: DbDiscount) => Promise<number>,
	): Promise<{
		applied: Array<{
			discount: DbDiscount;
			firstApplication: boolean;
			amount: number;
		}>;
		lines: InvoicePricingLine[];
		lineDiscounts: LineDiscount[][];
		amount: number;
	} | null> => {
		const stacking = discountStacking;
		const candidates: DiscountStackCandidate<DbDiscount>[] = [];
		const firstApplications = new Set<string>();
		for (const discountId of subscriptionDiscountIds(subscription).slice(
			0,
			stacking.maxStacked,
		)) {
			const discount = await findOne("discounts", [
				{ field: "id", value: discountId },
				{ field: "deleted", value: false },
			]);
			if (!discount) continue;
			const firstApplied = await firstDiscountApplication(
				subscription.id,
				discount.id,
			);
			if (
				firstApplied &&
				!discountCoversPeriod(discount, firstApplied, periodStart, subscription)
			) {
				continue;
			}
			const eligible = await discountEligibility(
				discount,
				subscription.customer_id,
				prices,
				!firstApplied,
			);
			if (!eligible) continue;
			const resolved = await requireDiscountAmountsIn(
				adapter,
				discount,
				subscription.currency,
			);
			const pricedDiscount = applyResolvedDiscountAmounts(discount, resolved);
			const base = discountableSubtotal(
				lines.map((line, index) => ({
					...line,
					discountable: line.discountable && (eligible[index] ?? false),
				})),
			);
			if (
				!firstApplied &&
				!(await canRedeemDiscount(
					pricedDiscount,
					subscription.customer_id,
					base,
					subscription.id,
				))
			) {
				continue;
			}
			if (!firstApplied) firstApplications.add(discount.id);
			candidates.push({
				discount: pricedDiscount,
				eligible,
				...(allowanceOf && { maxAmount: await allowanceOf(pricedDiscount) }),
			});
		}
		const stack = stackDiscounts(lines, candidates, stacking.stacking);
		if (stack.applied.length === 0) return null;
		return {
			applied: stack.applied.map((entry) => ({
				discount: entry.discount,
				firstApplication: firstApplications.has(entry.discount.id),
				amount: entry.amount,
			})),
			lines: lines.map((line, index) => ({
				...line,
				lineDiscount: stack.lineDiscounts[index] ?? 0,
			})),
			lineDiscounts: lines.map((_, index) =>
				stack.applied.flatMap(({ discount, lineAmounts }) => {
					const amount = lineAmounts[index] ?? 0;
					return amount > 0 ? [{ discount_id: discount.id, amount }] : [];
				}),
			),
			amount: stack.total,
		};
	};

	const redeemedAfterPeriodInvoice = async (
		subscriptionId: string,
		discountId: string,
		periodStart: Date,
		periodInvoice: DbInvoice,
	): Promise<boolean> => {
		const redemptions = (
			await findMany("discount_redemptions", [
				{ field: "subscription_id", value: subscriptionId },
				{ field: "discount_id", value: discountId },
			])
		).filter(
			(redemption) =>
				redemption.created_at.getTime() > periodInvoice.created_at.getTime(),
		);
		if (redemptions.some((redemption) => !redemption.invoice_id)) return true;
		const invoiceIds = redemptions.flatMap((redemption) =>
			redemption.invoice_id ? [redemption.invoice_id] : [],
		);
		return (
			invoiceIds.length > 0 &&
			(await count("invoices", [
				{ field: "id", value: invoiceIds, operator: "in" },
				{ field: "status", value: InvoiceStatus.VOID, operator: "ne" },
				{ field: "period_start", value: periodStart, operator: "gte" },
			])) > 0
		);
	};

	const billedPeriodDiscounts = async (
		subscription: DbSubscription,
	): Promise<DbDiscount[]> => {
		const periodStart = subscription.current_period_start;
		if (!periodStart) return [];
		const stackedIds = subscriptionDiscountIds(subscription);
		const periodInvoice = await findOne("invoices", [
			{ field: "subscription_id", value: subscription.id },
			{ field: "period_start", value: periodStart },
			{ field: "status", value: InvoiceStatus.VOID, operator: "ne" },
			{ field: "proration_purpose", value: null },
		]);
		const covering: DbDiscount[] = [];
		for (const discountId of stackedIds) {
			const discount = await findOne("discounts", [
				{ field: "id", value: discountId },
				...(periodInvoice ? [] : [{ field: "deleted" as const, value: false }]),
			]);
			if (!discount) continue;
			if (
				periodInvoice &&
				!(await redeemedAfterPeriodInvoice(
					subscription.id,
					discountId,
					periodStart,
					periodInvoice,
				))
			) {
				continue;
			}
			const firstApplied = await firstDiscountApplication(
				subscription.id,
				discount.id,
			);
			if (
				firstApplied &&
				discountCoversPeriod(discount, firstApplied, periodStart, subscription)
			) {
				covering.push(discount);
			}
		}
		if (covering.length > 0 || !periodInvoice) return covering;
		const invoiced = [
			...new Set(
				(
					await findAll("invoice_line_items", [
						{ field: "invoice_id", value: periodInvoice.id },
					])
				).flatMap((line) => (line.discount_id ? [line.discount_id] : [])),
			),
		].sort(
			(a, b) =>
				(stackedIds.indexOf(a) === -1
					? stackedIds.length
					: stackedIds.indexOf(a)) -
				(stackedIds.indexOf(b) === -1
					? stackedIds.length
					: stackedIds.indexOf(b)),
		);
		const found: DbDiscount[] = [];
		for (const discountId of invoiced) {
			const discount = await findOne("discounts", [
				{ field: "id", value: discountId },
			]);
			if (discount) found.push(discount);
		}
		return found;
	};

	const recordProrationRedemption = async (
		subscription: DbSubscription,
		redemptions: ReadonlyArray<{ discount_id: string; amount: number }>,
		invoiceId: string | null,
	) => {
		for (const redemption of redemptions) {
			await create("discount_redemptions", {
				discount_id: redemption.discount_id,
				customer_id: subscription.customer_id,
				subscription_id: subscription.id,
				invoice_id:
					invoiceId &&
					!(await invoiceCarriesDiscount(invoiceId, redemption.discount_id))
						? invoiceId
						: null,
				discount_amount: redemption.amount,
				currency: subscription.currency,
			});
		}
	};

	const linkPendingProrationRedemptions = async (
		subscriptionId: string,
		invoiceId: string,
	) => {
		const pending = await findMany("discount_redemptions", [
			{ field: "subscription_id", value: subscriptionId },
			{ field: "invoice_id", value: null },
		]);
		for (const redemption of pending) {
			if (await invoiceCarriesDiscount(invoiceId, redemption.discount_id)) {
				continue;
			}
			await update(
				"discount_redemptions",
				[{ field: "id", value: redemption.id }],
				{ invoice_id: invoiceId },
			);
		}
	};

	return {
		billedPeriodDiscounts,
		discountAppliedOnLiveInvoice,
		discountEligibility,
		linkPendingProrationRedemptions,
		recordProrationRedemption,
		resolveInvoiceDiscounts,
	};
};

export type DiscountsHelpers = ReturnType<typeof createDiscountsHelpers>;
