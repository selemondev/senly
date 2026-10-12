"use client";

import type { AnimatedNumberFormat } from "@senly/billing-core";
import { cn } from "@senly/ui";

import NumberFlow from "../vendor/number-flow/react";

export type { AnimatedNumberFormat };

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
