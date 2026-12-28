import { ApiError, type ErrorContext } from "@senly/errors";

import { readTrackedDiscountRedemptionIds } from "@/core/checkout/alternate-currencies";
import { now, realClock } from "@/core/context/clock";
import { priceInvoiceLines } from "@/core/db/adapters/internal/invoice-pricing";
import { internalMetadataOf } from "@/core/db/adapters/internal/responses/billing";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { resolveDiscountApplicability } from "@/core/discounts/applicability";
import { assertDiscountAttachable } from "@/core/discounts/attachable";
import {
	discountAvailability,
	discountResponseAvailability,
} from "@/core/discounts/availability";
import { requireDiscountAmountsIn } from "@/core/discounts/currency-options";
import {
	type DiscountStackingConfig,
	type DiscountStackingMode,
	refuseDiscountsPastLimit,
	stackDiscounts,
} from "@/core/discounts/stack";
import {
	countCodeTrialHolders,
	countDiscountTrialHolders,
} from "@/core/discounts/trial-holds";
import type { LineTaxCalculator } from "@/core/ledger/tax-allocation";
import type { CheckoutSessionResponse, DiscountResponse } from "@/core/schemas";
import { parsePublishedCurrency } from "@/core/schemas/versions/2026-12-27/api/published-currency";
import type {
	CheckoutSessionLineAmount,
	InternalAdapter,
} from "@/core/types/context";
import type { DBAdapter, DBTransactionAdapter } from "@/core/types/db/adapter";
import { exactInteger } from "@/core/utils/exact-integer";

export type DiscountedCheckoutLine = CheckoutSessionLineAmount & {
	discount_amount: number;
};

export type AppliedCheckoutDiscount = {
	discount_id: string;
	discount_code_id: string | null;
	amount: number;
};

export type CheckoutDiscountInput = {
	discount: DiscountResponse;
	discount_code_id: string | null;
};

export type CheckoutTotals = {
	lines: DiscountedCheckoutLine[];
	subtotal: number;
	discount: number;
	net: number;
	tax: number;
	total: number;
	discounts: AppliedCheckoutDiscount[];
};

type EligibleCheckoutDiscount = CheckoutDiscountInput & {
	eligible: readonly boolean[];
};

export const priceCheckoutLines = (
	lines: readonly CheckoutSessionLineAmount[],
	discounts: readonly EligibleCheckoutDiscount[],
	options: {
		lineTax?: LineTaxCalculator;
		customerId: string;
		stacking: DiscountStackingMode;
	},
): CheckoutTotals => {
	const stack = stackDiscounts(
		lines.map((line) => ({ amount: line.price_amount, discountable: true })),
		discounts.map((entry) => ({
			discount: entry.discount,
			eligible: entry.eligible,
		})),
		options.stacking,
	);
	const codeIds = new Map(
		discounts.map((entry) => [entry.discount, entry.discount_code_id]),
	);
	const invoiceLineTax = options.lineTax
		? {
				calculator: options.lineTax,
				customerId: addPrefix("customers", stripPrefix(options.customerId)),
			}
		: undefined;
	const pricing = priceInvoiceLines(
		lines.map((line, index) => ({
			amount: line.price_amount,
			taxRate: line.tax_rate,
			...(line.tax_behavior && { taxBehavior: line.tax_behavior }),
			discountable: true,
			lineDiscount: stack.lineDiscounts[index] ?? 0,
			...(invoiceLineTax && {
				taxSubject: {
					productId: addPrefix("products", stripPrefix(line.product_id)),
					priceId: line.price_id,
					currency: line.currency,
				},
			}),
		})),
		0,
		invoiceLineTax,
	);
	return {
		lines: lines.map((line, index) => ({
			...line,
			amount: pricing.lines[index]?.amount ?? line.amount,
			discount_amount: pricing.lines[index]?.discount_amount ?? 0,
			tax_amount: pricing.lines[index]?.tax_amount ?? 0,
		})),
		subtotal: pricing.subtotal,
		discount: pricing.discount,
		net: pricing.subtotal - pricing.discount,
		tax: pricing.tax,
		total: pricing.total,
		discounts: stack.applied.map((entry) => ({
			discount_id: entry.discount.id,
			discount_code_id: codeIds.get(entry.discount) ?? null,
			amount: entry.amount,
		})),
	};
};

const notApplicable = (
	message: string,
	reason: string,
	extra: ErrorContext = {},
): ApiError =>
	new ApiError(message, "DISCOUNT_NOT_APPLICABLE", 422, {
		reason,
		...extra,
	});

const countOwnedRedemptions = async (
	adapter: DBAdapter | DBTransactionAdapter,
	ownedRedemptionIds: readonly string[] | undefined,
	filter: {
		discountId: string;
		customerId?: string;
		discountCodeId?: string | null;
	},
): Promise<number> => {
	if (!ownedRedemptionIds || ownedRedemptionIds.length === 0) return 0;
	const { count } = getAdapterOperations(adapter);
	const rawIds = ownedRedemptionIds.map(stripPrefix);
	const where = [
		{ field: "id", value: rawIds, operator: "in" as const },
		{ field: "discount_id", value: stripPrefix(filter.discountId) },
	];
	if (filter.customerId !== undefined) {
		where.push({ field: "customer_id", value: stripPrefix(filter.customerId) });
	}
	if (filter.discountCodeId !== undefined && filter.discountCodeId !== null) {
		where.push({
			field: "discount_code_id",
			value: stripPrefix(filter.discountCodeId),
		});
	}
	return count("discount_redemptions", where);
};

export const resolveCheckoutDiscounts = async (
	adapter: DBAdapter | DBTransactionAdapter,
	internalAdapter: InternalAdapter,
	input: {
		discounts: readonly CheckoutDiscountInput[];
		customer_id: string;
		subscription_id?: string | null;
		owned_redemption_ids?: readonly string[];
		lines: readonly CheckoutSessionLineAmount[];
		lineTax?: LineTaxCalculator;
		stacking: DiscountStackingConfig;
	},
): Promise<CheckoutTotals> => {
	refuseDiscountsPastLimit(
		input.discounts.map((entry) => entry.discount.id),
		input.stacking,
		"discounts",
	);
	const eligibleDiscounts: EligibleCheckoutDiscount[] = [];
	for (const entry of input.discounts) {
		const { discount } = entry;
		if (discountResponseAvailability(discount, now()) === "inactive") {
			throw notApplicable(
				`Discount '${discount.code}' is not active`,
				"DISCOUNT_INACTIVE",
			);
		}
		const ownedForDiscount = await countOwnedRedemptions(
			adapter,
			input.owned_redemption_ids,
			{
				discountId: discount.id,
				customerId: input.customer_id,
			},
		);
		try {
			await assertDiscountAttachable(
				internalAdapter,
				{
					...discount,
					times_redeemed:
						Math.max(0, discount.times_redeemed - ownedForDiscount) +
						(await countDiscountTrialHolders(adapter, discount.id, {
							exceptSubscriptionId: input.subscription_id,
						})),
				},
				input.customer_id,
				{
					ownedRedemptions: ownedForDiscount,
					customerTrialHolds: await countDiscountTrialHolders(
						adapter,
						discount.id,
						{
							customerId: input.customer_id,
							exceptSubscriptionId: input.subscription_id,
						},
					),
				},
			);
		} catch (error) {
			if (error instanceof ApiError) {
				throw notApplicable(error.message, error.errorCode);
			}
			throw error;
		}
		if (entry.discount_code_id) {
			const { count, findOne } = getAdapterOperations(adapter);
			const codeId = stripPrefix(entry.discount_code_id);
			const code = await findOne("discount_codes", [
				{ field: "id", value: codeId },
			]);
			const ownedForCode = await countOwnedRedemptions(
				adapter,
				input.owned_redemption_ids,
				{
					discountId: discount.id,
					customerId: input.customer_id,
					discountCodeId: codeId,
				},
			);
			if (
				!code ||
				Math.max(
					0,
					(await count("discount_redemptions", [
						{ field: "discount_code_id", value: codeId },
					])) - ownedForCode,
				) +
					(await countCodeTrialHolders(
						adapter,
						discount.id,
						codeId,
						input.subscription_id,
					)) >=
					code.max_uses
			) {
				throw notApplicable(
					`Discount code for '${discount.code}' has reached its maximum uses`,
					"DISCOUNT_MAX_USES_REACHED",
				);
			}
		}
		const applicability = await resolveDiscountApplicability(adapter, {
			discount_id: discount.id,
			customer_id: input.customer_id,
			items: input.lines.map((line) => ({
				price_id: line.price_id,
				product_id: line.product_id,
			})),
		});
		if (!applicability.applicable) {
			throw notApplicable(applicability.message, applicability.code);
		}
		const sessionCurrency = input.lines[0]?.currency;
		let effectiveDiscount = discount;
		if (sessionCurrency) {
			const storedDiscount = await getAdapterOperations(adapter).findOne(
				"discounts",
				[
					{ field: "id", value: stripPrefix(discount.id) },
					{ field: "deleted", value: false },
				],
			);
			if (storedDiscount) {
				const resolved = await requireDiscountAmountsIn(
					adapter,
					storedDiscount,
					sessionCurrency,
				);
				effectiveDiscount = {
					...discount,
					percent_off: resolved.percent_off,
					amount_off: resolved.amount_off,
					currency: resolved.currency
						? parsePublishedCurrency(resolved.currency)
						: null,
					minimum_amount: resolved.minimum_amount,
					maximum_discount_amount: resolved.maximum_discount_amount,
				};
			}
		}
		const eligibleBase = input.lines.reduce(
			(sum, line, index) =>
				applicability.eligible[index] && line.price_amount > 0
					? exactInteger(sum + line.price_amount)
					: sum,
			0,
		);
		if (eligibleBase < effectiveDiscount.minimum_amount) {
			throw notApplicable(
				`Discount '${effectiveDiscount.code}' needs a subtotal of at least ${effectiveDiscount.minimum_amount}`,
				"DISCOUNT_MINIMUM_NOT_MET",
				{ minimum_amount: effectiveDiscount.minimum_amount },
			);
		}
		eligibleDiscounts.push({
			...entry,
			discount: effectiveDiscount,
			eligible: applicability.eligible,
		});
	}
	return priceCheckoutLines(input.lines, eligibleDiscounts, {
		lineTax: input.lineTax,
		customerId: input.customer_id,
		stacking: input.stacking.stacking,
	});
};

export const claimCheckoutDiscount = async (
	adapter: DBAdapter | DBTransactionAdapter,
	input: {
		discount_id: string;
		customer_id: string;
		discount_code_id?: string | null;
		owned_redemption_ids?: readonly string[];
	},
): Promise<boolean> => {
	const { findOne, update, count } = getAdapterOperations(adapter);
	const discountId = stripPrefix(input.discount_id);
	const customerId = stripPrefix(input.customer_id);
	const locked = await update(
		"discounts",
		[{ field: "id", value: discountId }],
		{
			updated_at: realClock.now(),
		},
	);
	const discount =
		locked ??
		(await findOne("discounts", [{ field: "id", value: discountId }]));
	if (!discount) return false;
	if (input.discount_code_id) {
		const codeId = stripPrefix(input.discount_code_id);
		const code = await update(
			"discount_codes",
			[{ field: "id", value: codeId }],
			{ updated_at: realClock.now() },
		);
		const ownedForCode = await countOwnedRedemptions(
			adapter,
			input.owned_redemption_ids,
			{
				discountId,
				customerId,
				discountCodeId: codeId,
			},
		);
		if (
			!code ||
			code.discount_id !== discountId ||
			(code.customer_id !== null && code.customer_id !== customerId) ||
			Math.max(
				0,
				(await count("discount_redemptions", [
					{ field: "discount_code_id", value: codeId },
				])) - ownedForCode,
			) +
				(await countCodeTrialHolders(adapter, discountId, codeId)) >=
				code.max_uses
		) {
			return false;
		}
	}
	const at = now();
	if (discountAvailability(discount, at) !== "available") return false;
	const ownedForDiscount = await countOwnedRedemptions(
		adapter,
		input.owned_redemption_ids,
		{
			discountId,
			customerId,
		},
	);
	if (
		discount.max_uses !== null &&
		discountAvailability(
			discount,
			at,
			Math.max(
				0,
				(await count("discount_redemptions", [
					{ field: "discount_id", value: discountId },
				])) - ownedForDiscount,
			) + (await countDiscountTrialHolders(adapter, discountId)),
		) === "used_up"
	) {
		return false;
	}
	return !(
		discount.max_uses_per_customer !== null &&
		Math.max(
			0,
			(await count("discount_redemptions", [
				{ field: "discount_id", value: discountId },
				{ field: "customer_id", value: customerId },
			])) - ownedForDiscount,
		) +
			(await countDiscountTrialHolders(adapter, discountId, { customerId })) >=
			discount.max_uses_per_customer
	);
};

export const recordCheckoutDiscountRedemption = async (
	adapter: DBAdapter | DBTransactionAdapter,
	input: {
		checkout_session_id: string;
		discount_id: string;
		customer_id: string;
		subscription_id: string | null;
		discount_amount: number;
		discount_code_id?: string | null;
	},
): Promise<void> => {
	const { create, findMany, findOne, update } = getAdapterOperations(adapter);
	const session = await findOne("checkout_sessions", [
		{ field: "id", value: stripPrefix(input.checkout_session_id) },
	]);
	if (!session) {
		throw new Error(`Checkout session ${input.checkout_session_id} not found`);
	}
	const rawDiscountId = stripPrefix(input.discount_id);
	const rawCustomerId = stripPrefix(input.customer_id);
	const rawSubscriptionId = input.subscription_id
		? stripPrefix(input.subscription_id)
		: null;
	const rawDiscountCodeId = input.discount_code_id
		? stripPrefix(input.discount_code_id)
		: null;
	const ownedIds = readTrackedDiscountRedemptionIds(
		internalMetadataOf(session),
	);
	if (ownedIds.length > 0) {
		const existingOwned = await findMany(
			"discount_redemptions",
			[
				{ field: "id", value: ownedIds, operator: "in" },
				{ field: "discount_id", value: rawDiscountId },
				{ field: "customer_id", value: rawCustomerId },
			],
			{ limit: 1 },
		);
		const owned = existingOwned[0];
		if (owned) {
			await update("discount_redemptions", [{ field: "id", value: owned.id }], {
				subscription_id: rawSubscriptionId,
				discount_amount: input.discount_amount,
				currency: session.currency,
				discount_code_id: rawDiscountCodeId ?? owned.discount_code_id,
			});
			return;
		}
	}
	await create("discount_redemptions", {
		discount_id: rawDiscountId,
		customer_id: rawCustomerId,
		invoice_id: null,
		subscription_id: rawSubscriptionId,
		discount_amount: input.discount_amount,
		currency: session.currency,
		discount_code_id: rawDiscountCodeId,
	});
};

export const findSessionDiscounts = async (
	internalAdapter: Pick<InternalAdapter, "findDiscountById">,
	session: Pick<CheckoutSessionResponse, "discounts">,
): Promise<CheckoutDiscountInput[]> => {
	const found: CheckoutDiscountInput[] = [];
	for (const entry of session.discounts) {
		const discount = await internalAdapter.findDiscountById(entry.discount_id);
		if (discount) {
			found.push({ discount, discount_code_id: entry.discount_code_id });
		}
	}
	return found;
};
