"use client";

import { cn } from "@senly/ui";

import type { Format } from "../vendor/number-flow/core/formatter";
import NumberFlow from "../vendor/number-flow/react";

/** `Intl.NumberFormatOptions` without scientific or engineering notation, which cannot roll. */
export type AnimatedNumberFormat = Format;

export type AnimatedNumberProps = {
	value: number;
	locales?: string;
	format?: AnimatedNumberFormat;
	prefix?: string;
	suffix?: string;
	className?: string;
};

/** A number that rolls its digits to each new value; the server renders the formatted string. */
export function AnimatedNumber({
	value,
	locales,
	format,
	prefix,
	suffix,
	className,
}: AnimatedNumberProps) {
	return (
		<NumberFlow
			value={value}
			locales={locales}
			format={format}
			prefix={prefix}
			suffix={suffix}
			className={cn("tabular-nums", className)}
		/>
	);
}
