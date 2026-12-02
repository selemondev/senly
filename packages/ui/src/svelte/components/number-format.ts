const MINUS = /[-\u2212\u2012\u2013\u2014\uFE63\uFF0D]/g;

export interface NumberLocale {
	format: (value: number | null) => string;
	parse: (text: string) => number | null;
	allowed: Set<string>;
}

export function numberLocale(
	locale: string | undefined,
	options: Intl.NumberFormatOptions | undefined,
): NumberLocale {
	const formatter = new Intl.NumberFormat(locale, options);
	const parts = formatter.formatToParts(-11111.1);
	const symbol = (type: Intl.NumberFormatPartTypes) =>
		parts.find((part) => part.type === type)?.value ?? "";
	const decimal =
		new Intl.NumberFormat(locale, { minimumFractionDigits: 1 })
			.formatToParts(1.1)
			.find((part) => part.type === "decimal")?.value ?? ".";
	const group = symbol("group");
	const percent = options?.style === "percent";
	const allowed = new Set(
		[
			decimal,
			group,
			"+",
			"-",
			...parts
				.filter((part) =>
					["currency", "percentSign", "literal", "minusSign", "unit"].includes(
						part.type,
					),
				)
				.flatMap((part) => Array.from(part.value)),
		].filter(Boolean),
	);
	const digits = new Map(
		Array.from({ length: 10 }, (_, digit) => [
			new Intl.NumberFormat(locale, { useGrouping: false }).format(digit),
			String(digit),
		]),
	);

	return {
		allowed,
		format: (value) => (value === null ? "" : formatter.format(value)),
		parse(text) {
			let normalized = "";
			for (const char of text.replace(MINUS, "-")) {
				const digit = digits.get(char) ?? (/\d/.test(char) ? char : undefined);
				if (digit !== undefined) normalized += digit;
				else if (char === decimal) normalized += ".";
				else if (char === "-" && !normalized.includes("-")) normalized += "-";
			}
			if (normalized === "" || normalized === "-" || normalized === ".") {
				return null;
			}
			const number = Number(normalized);
			if (!Number.isFinite(number)) return null;
			return percent ? number / 100 : number;
		},
	};
}

export function isNumeral(char: string): boolean {
	return /\p{Nd}/u.test(char);
}

export function cleanFloat(value: number): number {
	if (!Number.isFinite(value)) return value;
	const rounded = Number.parseFloat(value.toPrecision(15));
	const tolerance = Math.min(
		Number.EPSILON * Math.max(1, Math.abs(value)),
		1e-10,
	);
	return Math.abs(rounded - value) <= tolerance ? rounded : value;
}
