"use client";

import type { AnimatedNumberFormat } from "@senly/billing-core";
import { cn } from "@senly/ui/react";

import NumberFlow from "../vendor/number-flow/react";

export type { AnimatedNumberFormat };

export type AnimatedNumberProps = {
	value: number;
	locales?: string;
	format?: AnimatedNumberFormat;
	prefix?: string;
	suffix?: string;
	nonce?: string;
	className?: string;
};

/** A number that rolls its digits to each new value. */
export function AnimatedNumber({
	value,
	locales,
	format,
	prefix,
	suffix,
	nonce,
	className,
}: AnimatedNumberProps) {
	return (
		<NumberFlow
			value={value}
			locales={locales}
			format={format}
			prefix={prefix}
			suffix={suffix}
			nonce={nonce}
			className={cn("tabular-nums", className)}
		/>
	);
}
