"use client";

import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

type LabelProps = ComponentPropsWithoutRef<"label">;

const Label = forwardRef<HTMLLabelElement, LabelProps>(function Label(
	{ className, ...props },
	ref,
) {
	return (
		<label
			ref={ref}
			data-slot="label"
			className={cn("senly-label", className)}
			{...props}
		/>
	);
});

export type { LabelProps };
export { Label };
