"use client";

import { Toggle as TogglePrimitive } from "@base-ui/react/toggle";
import type { VariantProps } from "class-variance-authority";
import { cva } from "class-variance-authority";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

const toggleVariants = cva("senly-toggle", {
	variants: {
		variant: {
			default: "senly-toggle--default",
			outline: "senly-toggle--outline",
		},
		size: {
			sm: "senly-toggle--sm",
			default: "senly-toggle--size-default",
			lg: "senly-toggle--lg",
		},
	},
	defaultVariants: {
		variant: "default",
		size: "default",
	},
});

type ToggleProps = ComponentPropsWithoutRef<typeof TogglePrimitive> &
	VariantProps<typeof toggleVariants>;

const Toggle = forwardRef<HTMLButtonElement, ToggleProps>(function Toggle(
	{ className, variant = "default", size = "default", ...props },
	ref,
) {
	return (
		<TogglePrimitive
			ref={ref}
			data-slot="toggle"
			className={cn(toggleVariants({ variant, size, className }))}
			{...props}
		/>
	);
});

export type { ToggleProps };
export { Toggle, toggleVariants };
