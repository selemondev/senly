import { exactInteger } from "@/core/utils/exact-integer";

export type BillingInterval = "DAY" | "WEEK" | "MONTH" | "YEAR";
export type ReportInterval = "day" | "week" | "month";

const PERIODS_PER_YEAR = { DAY: 365n, WEEK: 52n, MONTH: 12n, YEAR: 1n };

export type MonthlyShare = { numerator: bigint; denominator: bigint };

export const monthlyShare = (
	amount: number,
	interval: BillingInterval,
	intervalCount: number | null,
): MonthlyShare => {
	const count = exactInteger(intervalCount ?? 1);
	if (count < 1)
		throw new RangeError("Billing interval count must be positive");
	return {
		numerator: BigInt(exactInteger(amount)) * PERIODS_PER_YEAR[interval],
		denominator: 12n * BigInt(count),
	};
};

export const addShares = (
	left: MonthlyShare | undefined,
	right: MonthlyShare,
): MonthlyShare => {
	if (!left) return right;
	let a = left.denominator;
	let b = right.denominator;
	while (b !== 0n) [a, b] = [b, a % b];
	const common = (left.denominator / a) * right.denominator;
	return {
		numerator:
			left.numerator * (right.denominator / a) +
			right.numerator * (left.denominator / a),
		denominator: common,
	};
};

// Match Math.round, including negative halves, after combining one customer's subscriptions.
export const roundMonthly = ({ numerator, denominator }: MonthlyShare) => {
	const remainder = numerator % denominator;
	const adjustment =
		2n * remainder >= denominator
			? 1n
			: 2n * remainder < -denominator
				? -1n
				: 0n;
	return exactInteger(numerator / denominator + adjustment);
};

export type MrrMovements = {
	starting_mrr: number;
	mrr: number;
	new_mrr: number;
	expansion_mrr: number;
	contraction_mrr: number;
	churned_mrr: number;
	net_new_mrr: number;
	customers_at_start: number;
	active_customers: number;
	new_customers: number;
	churned_customers: number;
};

export const mrrMovements = (
	start: ReadonlyMap<string, number>,
	end: ReadonlyMap<string, number>,
): MrrMovements => {
	const movements: MrrMovements = {
		starting_mrr: 0,
		mrr: 0,
		new_mrr: 0,
		expansion_mrr: 0,
		contraction_mrr: 0,
		churned_mrr: 0,
		net_new_mrr: 0,
		customers_at_start: 0,
		active_customers: 0,
		new_customers: 0,
		churned_customers: 0,
	};
	for (const customerId of new Set([...start.keys(), ...end.keys()])) {
		const before = start.get(customerId) ?? 0;
		const after = end.get(customerId) ?? 0;
		movements.starting_mrr = exactInteger(movements.starting_mrr + before);
		movements.mrr = exactInteger(movements.mrr + after);
		if (before > 0) movements.customers_at_start += 1;
		if (after > 0) movements.active_customers += 1;
		if (before === 0 && after > 0) {
			movements.new_mrr += after;
			movements.new_customers += 1;
		} else if (before > 0 && after === 0) {
			movements.churned_mrr += before;
			movements.churned_customers += 1;
		} else if (after > before) {
			movements.expansion_mrr += after - before;
		} else {
			movements.contraction_mrr += before - after;
		}
	}
	movements.net_new_mrr = exactInteger(movements.mrr - movements.starting_mrr);
	return movements;
};

export type ReportPeriod = { start: number; end: number };

const DAY_SECONDS = 86_400;

const addMonthsClamped = (origin: Date, months: number): number => {
	const year = origin.getUTCFullYear();
	const month = origin.getUTCMonth() + months;
	const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
	return (
		Date.UTC(
			year,
			month,
			Math.min(origin.getUTCDate(), lastDay),
			origin.getUTCHours(),
			origin.getUTCMinutes(),
			origin.getUTCSeconds(),
		) / 1000
	);
};

export const reportPeriods = (input: {
	start: number;
	end: number;
	interval: ReportInterval;
	limit?: number;
}): ReportPeriod[] => {
	const origin = new Date(input.start * 1000);
	const boundaryAt = (index: number) =>
		input.interval === "month"
			? addMonthsClamped(origin, index)
			: input.start + index * (input.interval === "week" ? 7 : 1) * DAY_SECONDS;
	const periods: ReportPeriod[] = [];
	const limit = input.limit ?? Number.POSITIVE_INFINITY;
	for (
		let index = 0;
		boundaryAt(index) < input.end && periods.length <= limit;
		index++
	) {
		periods.push({
			start: boundaryAt(index),
			end: Math.min(boundaryAt(index + 1), input.end),
		});
	}
	return periods;
};
