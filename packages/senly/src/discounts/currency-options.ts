import { ApiError } from "@senly/errors";

import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import type { DBAdapter, DBTransactionAdapter } from "@/core/types/db/adapter";
import type {
	DbDiscount,
	DbDiscountCurrencyOption,
} from "@/core/types/db/schema/db";

const CURRENCY_CODE_RE = /^[A-Z]{3}$/;

export type DiscountCurrencyOptionLike = {
	currency: string;
	amount_off: number | null;
	minimum_amount: number;
	maximum_discount_amount: number;
};

export type DiscountWithAmounts = {
	type: "PERCENTAGE" | "FIXED_AMOUNT";
	percent_off: number | null;
	percent_basis_points: number | null;
	amount_off: number | null;
	minimum_amount: number;
	maximum_discount_amount: number;
	currency: string | null;
};

export type ResolvedDiscountAmounts = {
	type: "PERCENTAGE" | "FIXED_AMOUNT";
	percent_off: number | null;
	percent_basis_points: number | null;
	amount_off: number | null;
	minimum_amount: number;
	maximum_discount_amount: number;
	currency: string | null;
};

const toDiscountWithAmounts = (discount: DbDiscount): DiscountWithAmounts => ({
	type: discount.type === "PERCENTAGE" ? "PERCENTAGE" : "FIXED_AMOUNT",
	percent_off:
		discount.percent_off === null || discount.percent_off === undefined
			? null
			: Number(discount.percent_off),
	percent_basis_points:
		discount.percent_basis_points === null ||
		discount.percent_basis_points === undefined
			? null
			: Number(discount.percent_basis_points),
	amount_off:
		discount.amount_off === null || discount.amount_off === undefined
			? null
			: Number(discount.amount_off),
	minimum_amount: Number(discount.minimum_amount ?? 0),
	maximum_discount_amount: Number(discount.maximum_discount_amount ?? 0),
	currency:
		discount.currency === null || discount.currency === undefined
			? null
			: String(discount.currency),
});

const toDiscountCurrencyOption = (
	row: DbDiscountCurrencyOption,
): DiscountCurrencyOptionLike => ({
	currency: String(row.currency),
	amount_off:
		row.amount_off === null || row.amount_off === undefined
			? null
			: Number(row.amount_off),
	minimum_amount: Number(row.minimum_amount ?? 0),
	maximum_discount_amount: Number(row.maximum_discount_amount ?? 0),
});

const withTransaction = async <T>(
	adapter: DBAdapter | DBTransactionAdapter,
	fn: () => Promise<T>,
): Promise<T> =>
	"transaction" in adapter ? await runWithTransaction(adapter, fn) : await fn();

const assertValidCurrency = (currency: string): void => {
	if (!CURRENCY_CODE_RE.test(currency)) {
		throw new ApiError(
			`Currency '${currency}' must be a 3-letter uppercase ISO code`,
			"VALIDATION_ERROR",
			400,
			{ param: "currency" },
		);
	}
};

export const discountHoldsAmount = (
	discount: Pick<
		DiscountWithAmounts,
		"type" | "amount_off" | "minimum_amount" | "maximum_discount_amount"
	>,
	currencyOptions: readonly DiscountCurrencyOptionLike[] = [],
): boolean =>
	discount.type === "FIXED_AMOUNT" ||
	discount.amount_off !== null ||
	discount.minimum_amount > 0 ||
	discount.maximum_discount_amount > 0 ||
	currencyOptions.some(
		(option) =>
			option.amount_off !== null ||
			option.minimum_amount > 0 ||
			option.maximum_discount_amount > 0,
	);

export const discountAmountsIn = (
	discount: DiscountWithAmounts,
	currency: string,
	currencyOptions: readonly DiscountCurrencyOptionLike[] = [],
): ResolvedDiscountAmounts | null => {
	if (!CURRENCY_CODE_RE.test(currency)) return null;

	const holdsAmount = discountHoldsAmount(discount, currencyOptions);
	if (discount.type === "PERCENTAGE" && !holdsAmount) {
		return {
			type: "PERCENTAGE",
			percent_off: discount.percent_off,
			percent_basis_points: discount.percent_basis_points ?? null,
			amount_off: null,
			minimum_amount: 0,
			maximum_discount_amount: 0,
			currency: null,
		};
	}

	if (discount.currency === currency) {
		if (
			discount.type === "FIXED_AMOUNT" &&
			(discount.amount_off === null || discount.amount_off <= 0)
		) {
			return null;
		}
		return {
			type: discount.type,
			percent_off: discount.percent_off,
			percent_basis_points: discount.percent_basis_points ?? null,
			amount_off: discount.type === "FIXED_AMOUNT" ? discount.amount_off : null,
			minimum_amount: discount.minimum_amount,
			maximum_discount_amount: discount.maximum_discount_amount,
			currency: discount.currency,
		};
	}

	const option = currencyOptions.find((entry) => entry.currency === currency);
	if (!option) return null;

	if (
		discount.type === "FIXED_AMOUNT" &&
		(option.amount_off === null || option.amount_off <= 0)
	) {
		return null;
	}

	return {
		type: discount.type,
		percent_off: discount.percent_off,
		percent_basis_points: discount.percent_basis_points ?? null,
		amount_off: discount.type === "FIXED_AMOUNT" ? option.amount_off : null,
		minimum_amount: option.minimum_amount,
		maximum_discount_amount: option.maximum_discount_amount,
		currency: option.currency,
	};
};

export const resolveDiscountAmountsIn = async (
	adapter: DBAdapter | DBTransactionAdapter,
	discount: DbDiscount,
	currency: string,
): Promise<ResolvedDiscountAmounts | null> => {
	if (!CURRENCY_CODE_RE.test(currency)) return null;
	const normalized = toDiscountWithAmounts(discount);
	if (normalized.currency === currency) {
		return discountAmountsIn(normalized, currency, []);
	}
	const { findMany } = getAdapterOperations(adapter);
	const options = (
		await findMany("discount_currency_options", [
			{ field: "discount_id", value: stripPrefix(String(discount.id)) },
		])
	).map(toDiscountCurrencyOption);
	return discountAmountsIn(normalized, currency, options);
};

export const discountCurrencyMismatchError = (
	discountId: string,
	currency: string,
): ApiError =>
	new ApiError(
		`Discount '${addPrefix("discounts", stripPrefix(discountId))}' has no amount for currency '${currency}'`,
		"CURRENCY_MISMATCH",
		400,
		{ param: "discount_id", currency },
	);

export const requireDiscountAmountsIn = async (
	adapter: DBAdapter | DBTransactionAdapter,
	discount: DbDiscount,
	currency: string,
): Promise<ResolvedDiscountAmounts> => {
	const resolved = await resolveDiscountAmountsIn(adapter, discount, currency);
	if (!resolved) {
		throw discountCurrencyMismatchError(String(discount.id), currency);
	}
	return resolved;
};

export const applyResolvedDiscountAmounts = <T extends DbDiscount>(
	discount: T,
	resolved: ResolvedDiscountAmounts,
): T => ({
	...discount,
	percent_off: resolved.percent_off,
	percent_basis_points: resolved.percent_basis_points,
	amount_off: resolved.amount_off,
	minimum_amount: resolved.minimum_amount,
	maximum_discount_amount: resolved.maximum_discount_amount,
	currency: resolved.currency,
});

export const setDiscountCurrencyOption = async (
	adapter: DBAdapter | DBTransactionAdapter,
	input: {
		discount_id: string;
		currency: string;
		amount_off?: number | null;
		minimum_amount?: number;
		maximum_discount_amount?: number;
	},
): Promise<DbDiscountCurrencyOption> => {
	assertValidCurrency(input.currency);
	const minimumAmount = input.minimum_amount ?? 0;
	const maximumDiscountAmount = input.maximum_discount_amount ?? 0;
	if (!Number.isSafeInteger(minimumAmount) || minimumAmount < 0) {
		throw new ApiError(
			"minimum_amount must be a non-negative integer",
			"VALIDATION_ERROR",
			400,
			{ param: "minimum_amount" },
		);
	}
	if (
		!Number.isSafeInteger(maximumDiscountAmount) ||
		maximumDiscountAmount < 0
	) {
		throw new ApiError(
			"maximum_discount_amount must be a non-negative integer",
			"VALIDATION_ERROR",
			400,
			{ param: "maximum_discount_amount" },
		);
	}

	return withTransaction(adapter, async () => {
		const { findMany, create, update } = getAdapterOperations(adapter);
		const rawDiscountId = stripPrefix(input.discount_id);
		const [discount] = await findMany(
			"discounts",
			[
				{ field: "id", value: rawDiscountId },
				{ field: "deleted", value: false },
			],
			{ limit: 1, lock: "update" },
		);
		if (!discount) {
			throw new ApiError(
				`Discount '${addPrefix("discounts", rawDiscountId)}' not found`,
				"DISCOUNT_NOT_FOUND",
				404,
			);
		}
		if (discount.currency !== null && discount.currency === input.currency) {
			throw new ApiError(
				`Discount '${addPrefix("discounts", discount.id)}' already uses '${input.currency}' as its own currency`,
				"VALIDATION_ERROR",
				400,
				{ param: "currency" },
			);
		}
		if (discount.type === "FIXED_AMOUNT") {
			if (
				input.amount_off === undefined ||
				input.amount_off === null ||
				!Number.isSafeInteger(input.amount_off) ||
				input.amount_off <= 0
			) {
				throw new ApiError(
					"amount_off must be a positive integer for FIXED_AMOUNT discounts",
					"VALIDATION_ERROR",
					400,
					{ param: "amount_off" },
				);
			}
		} else if (input.amount_off !== undefined && input.amount_off !== null) {
			throw new ApiError(
				"amount_off is not allowed for PERCENTAGE discounts",
				"VALIDATION_ERROR",
				400,
				{ param: "amount_off" },
			);
		}

		const amountOff =
			discount.type === "FIXED_AMOUNT" ? (input.amount_off ?? null) : null;
		const [existing] = await findMany(
			"discount_currency_options",
			[
				{ field: "discount_id", value: discount.id },
				{ field: "currency", value: input.currency },
			],
			{ limit: 1, lock: "update" },
		);
		const at = realClock.now();
		if (existing) {
			const updated = await update(
				"discount_currency_options",
				[{ field: "id", value: existing.id }],
				{
					amount_off: amountOff,
					minimum_amount: minimumAmount,
					maximum_discount_amount: maximumDiscountAmount,
					updated_at: at,
				},
			);
			return updated ?? existing;
		}
		return create("discount_currency_options", {
			discount_id: discount.id,
			currency: input.currency,
			amount_off: amountOff,
			minimum_amount: minimumAmount,
			maximum_discount_amount: maximumDiscountAmount,
			created_at: at,
			updated_at: at,
		});
	});
};
