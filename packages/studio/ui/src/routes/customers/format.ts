import type { CustomerSummary } from "../../../../src/lanes/domain/contract";

/**
 * Presentation helpers for the domain screens. Money is the one that has to
 * be right: every amount Senly stores is an integer in the currency's minor
 * unit, so rendering the integer — or dividing it by a hard-coded 100 —
 * misstates the number for the currencies that do not have two decimals.
 */

/**
 * The exponent comes from the runtime's own currency data rather than a
 * table we would have to maintain: JPY resolves to 0 fraction digits, BHD to
 * 3, and an unknown code falls back to 2 without throwing.
 */
const minorUnitDigits = (currency: string): number => {
	try {
		const options = new Intl.NumberFormat("en-US", {
			style: "currency",
			currency,
		}).resolvedOptions();
		return options.maximumFractionDigits ?? 2;
	} catch {
		return 2;
	}
};

/** `1999, "usd"` -> `$19.99`; `1999, "jpy"` -> `¥1,999`. */
export const formatMoney = (minorUnits: number, currency: string): string => {
	const code = currency.toUpperCase();
	const digits = minorUnitDigits(code);
	const major = minorUnits / 10 ** digits;
	try {
		return new Intl.NumberFormat("en-US", {
			style: "currency",
			currency: code,
			minimumFractionDigits: digits,
			maximumFractionDigits: digits,
		}).format(major);
	} catch {
		// An unknown code still deserves the scaled amount, not the raw integer.
		return `${major.toFixed(digits)} ${code}`;
	}
};

const DATE_TIME = new Intl.DateTimeFormat("en-US", {
	dateStyle: "medium",
	timeStyle: "short",
});

/** ISO string in, local wall-clock out; an unparseable value stays visible. */
export const formatDateTime = (iso: string | null): string => {
	if (iso === null) return "—";
	const at = new Date(iso);
	return Number.isNaN(at.getTime()) ? iso : DATE_TIME.format(at);
};

/**
 * A customer with neither name nor email is still a row someone has to
 * recognise, so the id is the last resort rather than an empty cell.
 */
export const customerLabel = (customer: CustomerSummary): string => {
	const name = [customer.firstName, customer.lastName]
		.filter((part): part is string => part !== null && part !== "")
		.join(" ");
	if (name !== "") return name;
	return customer.email ?? customer.phoneNumber ?? customer.id;
};

/** `null` and `""` both mean "nothing to show" in a dense table. */
export const orDash = (value: string | null | undefined): string =>
	value === null || value === undefined || value === "" ? "—" : value;
