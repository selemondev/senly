"use client";

import type { ComponentPropsWithoutRef, CSSProperties } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

type AspectRatioProps = ComponentPropsWithoutRef<"div"> & {
	ratio?: number;
};

const AspectRatio = forwardRef<HTMLDivElement, AspectRatioProps>(
	function AspectRatio({ className, ratio = 1, style, ...props }, ref) {
		return (
			<div
				ref={ref}
				data-slot="aspect-ratio"
				className={cn("senly-aspect-ratio", className)}
				style={{ aspectRatio: String(ratio), ...(style as CSSProperties) }}
				{...props}
			/>
		);
	},
);

export type { AspectRatioProps };
export { AspectRatio };
