"use client";

import { attachScrollFade } from "@senly/billing-core";
import { cn } from "@senly/ui/react";
import type { ComponentPropsWithoutRef } from "react";
import { useEffect, useRef } from "react";

export type ScrollFadeListProps = ComponentPropsWithoutRef<"div"> & {
	maxHeight?: string;
};

export function ScrollFadeList({
	maxHeight,
	className,
	style,
	children,
	...props
}: ScrollFadeListProps) {
	const ref = useRef<HTMLDivElement>(null);

	useEffect(() => {
		const node = ref.current;
		if (!node) return;
		return attachScrollFade(node);
	}, []);

	return (
		<div
			{...props}
			ref={ref}
			className={cn("senly-scroll-fade", className)}
			style={maxHeight ? { ...style, maxHeight } : style}
		>
			{children}
		</div>
	);
}
