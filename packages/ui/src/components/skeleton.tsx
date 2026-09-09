"use client";

import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

type SkeletonProps = ComponentPropsWithoutRef<"div">;

const Skeleton = forwardRef<HTMLDivElement, SkeletonProps>(function Skeleton(
	{ className, ...props },
	ref,
) {
	return (
		<div
			ref={ref}
			data-slot="skeleton"
			className={cn("senly-skeleton", className)}
			{...props}
		/>
	);
});

export type { SkeletonProps };
export { Skeleton };
