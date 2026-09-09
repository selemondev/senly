"use client";

import type { VariantProps } from "class-variance-authority";
import { cva } from "class-variance-authority";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

const badgeVariants = cva("senly-badge", {
	variants: {
		variant: {
			default: "senly-badge--default",
			secondary: "senly-badge--secondary",
			outline: "senly-badge--outline",
			destructive: "senly-badge--destructive",
		},
	},
	defaultVariants: {
		variant: "default",
	},
});

type BadgeProps = ComponentPropsWithoutRef<"span"> &
	VariantProps<typeof badgeVariants>;

const Badge = forwardRef<HTMLSpanElement, BadgeProps>(function Badge(
	{ className, variant = "default", ...props },
	ref,
) {
	return (
		<span
			ref={ref}
			data-slot="badge"
			data-variant={variant}
			className={cn(badgeVariants({ variant, className }))}
			{...props}
		/>
	);
});

export type { BadgeProps };
export { Badge, badgeVariants };
