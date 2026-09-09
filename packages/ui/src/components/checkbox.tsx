"use client";

import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

type CheckboxProps = ComponentPropsWithoutRef<typeof CheckboxPrimitive.Root>;

const Checkbox = forwardRef<HTMLButtonElement, CheckboxProps>(function Checkbox(
	{ className, ...props },
	ref,
) {
	return (
		<CheckboxPrimitive.Root
			ref={ref}
			data-slot="checkbox"
			className={cn("senly-checkbox", className)}
			{...props}
		>
			<CheckboxPrimitive.Indicator
				data-slot="checkbox-indicator"
				className="senly-checkbox__indicator"
			>
				<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
					<path
						d="M13 4.5 6.5 11 3.5 8"
						stroke="currentColor"
						strokeWidth="2"
						strokeLinecap="round"
						strokeLinejoin="round"
					/>
				</svg>
			</CheckboxPrimitive.Indicator>
		</CheckboxPrimitive.Root>
	);
});

export type { CheckboxProps };
export { Checkbox };
