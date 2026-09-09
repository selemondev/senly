"use client";

import { Progress as ProgressPrimitive } from "@base-ui/react/progress";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

type ProgressProps = ComponentPropsWithoutRef<typeof ProgressPrimitive.Root>;

const Progress = forwardRef<HTMLDivElement, ProgressProps>(function Progress(
	{ className, ...props },
	ref,
) {
	return (
		<ProgressPrimitive.Root
			ref={ref}
			data-slot="progress"
			className={cn("senly-progress", className)}
			{...props}
		>
			<ProgressPrimitive.Track className="senly-progress__track">
				<ProgressPrimitive.Indicator className="senly-progress__indicator" />
			</ProgressPrimitive.Track>
		</ProgressPrimitive.Root>
	);
});

export type { ProgressProps };
export { Progress };
