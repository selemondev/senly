"use client";

import { cn } from "@senly/ui";
import type { ComponentPropsWithoutRef } from "react";
import { useEffect, useRef } from "react";

export type ScrollFadeListProps = ComponentPropsWithoutRef<"div"> & {
	/** Caps the height; content past it scrolls. Any CSS length. */
	maxHeight?: string;
};

/** A scroll area whose edges fade only when more content lies that way. */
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
		const update = () => {
			const top = node.scrollTop > 1;
			const bottom = node.scrollTop + node.clientHeight < node.scrollHeight - 1;
			node.toggleAttribute("data-fade-top", top);
			node.toggleAttribute("data-fade-bottom", bottom);
		};
		update();
		node.addEventListener("scroll", update, { passive: true });
		const observer = new ResizeObserver(update);
		observer.observe(node);
		for (const child of node.children) observer.observe(child);
		return () => {
			node.removeEventListener("scroll", update);
			observer.disconnect();
		};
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
