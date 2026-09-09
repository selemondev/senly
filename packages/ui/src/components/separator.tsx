"use client";

import { Separator as SeparatorPrimitive } from "@base-ui/react/separator";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

type SeparatorProps = SeparatorPrimitive.Props;

const Separator = forwardRef<HTMLDivElement, SeparatorProps>(function Separator(
	{ className, orientation = "horizontal", ...props },
	ref,
) {
	return (
		<SeparatorPrimitive
			ref={ref}
			orientation={orientation}
			data-slot="separator"
			className={cn("senly-separator", className)}
			{...props}
		/>
	);
});

export type { SeparatorProps };
export { Separator };
