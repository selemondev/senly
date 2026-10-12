import type { Format } from "./vendor/number-flow/core/formatter";

/** `Intl.NumberFormatOptions` without scientific or engineering notation, which cannot roll. */
export type AnimatedNumberFormat = Format;

const defaultNumberFormat = new Intl.NumberFormat();

/** The default-locale number format; components roll numbers only while this formatter is in use. */
export function formatNumber(n: number): string {
	return defaultNumberFormat.format(n);
}
