import { ApiError, SenlyError } from "@senly/errors";
import * as z from "zod";

import { realClock } from "@/core/context/clock";
import { MS_PER_DAY } from "@/core/db/adapters/internal/adapter-constants";
import { addPrefix } from "@/core/db/utils";
import type { Where } from "@/core/types/db/adapter";
import type { DbInvoice } from "@/core/types/db/schema/db";

export const testClockRef = (testClockId: string | null | undefined) =>
	testClockId ? addPrefix("test_clocks", testClockId) : null;

export const objectMode = (
	testClockId: string | null | undefined,
	runningMode?: () => "live" | "test" | "none",
): "live" | "test" =>
	testClockId ? "test" : runningMode?.() === "live" ? "live" : "test";

export const periodEndMatches = (periodEnd: Date): Where[] => [
	{ field: "current_period_end", value: periodEnd, operator: "gte" },
	{
		field: "current_period_end",
		value: new Date(periodEnd.getTime() + 1),
		operator: "lt",
	},
];

export const createTimestampPair = () => {
	const stamp = realClock.now();
	return {
		created_at: stamp,
		updated_at: stamp,
	};
};

const INTEGER_STRING = /^-?\d+$/;

type DecimalColumnValue = string | number | bigint | null;

export const integerDecimalString = (
	table: string,
	column: string,
	value: DecimalColumnValue,
): string => {
	const parsed = z.string().safeParse(value);
	if (parsed.success && INTEGER_STRING.test(parsed.data)) {
		return parsed.data;
	}
	const received = parsed.success
		? "a non-integer string"
		: Object.prototype.toString.call(value).slice(8, -1).toLowerCase();
	throw new SenlyError(
		`${table}.${column} arrived as ${value === null ? "null" : received}; decimal(38, 0) columns must reach Senly as integer strings. Remove any custom pg NUMERIC type parser and the mysql2 \`decimalNumbers\` option.`,
	);
};

export const integerDecimal = (
	table: string,
	column: string,
	value: DecimalColumnValue,
): bigint => BigInt(integerDecimalString(table, column, value));

export const invoiceIssuedAt = (invoice: DbInvoice): Date | null =>
	invoice.test_clock_id === null ? invoice.created_at : invoice.period_start;

export const earliestDue = <R extends { id: string; at: Date | null }>(
	rows: R[],
	notAfter: Date,
): (R & { at: Date }) | null => {
	let best: (R & { at: Date }) | null = null;
	for (const entry of rows) {
		const { id, at } = entry;
		if (!at || at.getTime() > notAfter.getTime()) continue;
		if (
			!best ||
			at.getTime() < best.at.getTime() ||
			(at.getTime() === best.at.getTime() && id < best.id)
		) {
			best = { ...entry, at };
		}
	}
	return best;
};

export const addDaysToDate = (from: Date, days: number): Date =>
	new Date(from.getTime() + days * MS_PER_DAY);

export const paymentMethodChanged = (
	methodId: string,
	action: "detached" | "deleted",
) =>
	new ApiError(
		`Payment method '${addPrefix("payment_methods", methodId)}' changed before it could be ${action}; retrieve it and try again.`,
		"PAYMENT_METHOD_CHANGED",
		409,
	);

export const subscriptionItemGone = (itemId: string) =>
	new ApiError(
		`No subscription item found with id: '${addPrefix("subscription_items", itemId)}'`,
		"SUBSCRIPTION_ITEM_NOT_FOUND",
		404,
	);
