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

const DATE = new Intl.DateTimeFormat("en-US", {
	month: "short",
	day: "numeric",
	year: "numeric",
});

/** ISO string in, local wall-clock out; an unparseable value stays visible. */
export const formatDateTime = (iso: string | null): string => {
	if (iso === null) return "—";
	const at = new Date(iso);
	return Number.isNaN(at.getTime()) ? iso : DATE_TIME.format(at);
};

/**
 * `Dec 25, 2025`: what a reader scanning a list of people needs. The exact
 * instant is not lost — every caller puts the ISO string in a `title`, so the
 * precise value is one hover away instead of occupying a column.
 */
export const formatDate = (iso: string | null): string => {
	if (iso === null) return "—";
	const at = new Date(iso);
	return Number.isNaN(at.getTime()) ? iso : DATE.format(at);
};

/**
 * What to call this customer on screen.
 *
 * A seeded instance is full of customers who never gave a name, and an email
 * address is how their owner thinks of them — so the address's local part
 * stands in for the name rather than leaving the identity column half empty.
 * The id is the last resort: a customer with nothing else is still someone
 * who has to be recognisable in a list.
 */
export const customerName = (customer: CustomerSummary): string => {
	const name = [customer.firstName, customer.lastName]
		.filter((part): part is string => part !== null && part !== "")
		.join(" ");
	if (name !== "") return name;
	if (customer.email !== null && customer.email !== "") {
		const at = customer.email.indexOf("@");
		return at === -1 ? customer.email : customer.email.slice(0, at);
	}
	return customer.phoneNumber ?? customer.id;
};

/**
 * Up to two letters for the avatar. `.`, `_` and `-` inside an email's local
 * part are word breaks in practice (`terry.njoroge39` -> `TN`), so they are
 * treated as such before the initials are taken.
 */
export const customerInitials = (customer: CustomerSummary): string => {
	const words = customerName(customer)
		.replace(/[._\-+]+/g, " ")
		.split(/\s+/)
		.map((word) => word.replace(/[^\p{L}\p{N}]/gu, ""))
		.filter((word) => word !== "");
	if (words.length === 0) return "?";
	const first = words[0] ?? "";
	const second = words[1];
	const letters =
		second === undefined ? first.slice(0, 2) : `${first[0]}${second[0]}`;
	return letters.toUpperCase();
};

/**
 * Status vocabulary of the payments domain, mapped onto a tone rather than a
 * `@senly/ui` variant. The library's emphasis variant is the brand fill, and
 * a bright orange `SUCCEEDED` reads as a warning — the one thing a payment
 * status must never do. Tones are coloured in `domain.css`, where success and
 * failure can be told apart at a glance in both themes; everything in between
 * (PENDING, OPEN, REQUIRES_ACTION, …) stays quiet.
 */
export type StatusTone = "positive" | "negative" | "neutral";

const STATUS_TONES: Record<string, StatusTone> = {
	SUCCEEDED: "positive",
	ACTIVE: "positive",
	PAID: "positive",
	TRIALING: "positive",
	FAILED: "negative",
	CANCELED: "negative",
	UNPAID: "negative",
	PAST_DUE: "negative",
};

export const statusTone = (status: string): StatusTone =>
	STATUS_TONES[status.toUpperCase()] ?? "neutral";

/** `null` and `""` both mean "nothing to show" in a dense table. */
export const orDash = (value: string | null | undefined): string =>
	value === null || value === undefined || value === "" ? "—" : value;
