"use client";

import { ScrollArea as ScrollAreaPrimitive } from "@base-ui/react/scroll-area";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

const ScrollArea = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof ScrollAreaPrimitive.Root>
>(function ScrollArea({ className, children, ...props }, ref) {
	return (
		<ScrollAreaPrimitive.Root
			ref={ref}
			data-slot="scroll-area"
			className={cn("senly-scroll-area", className)}
			{...props}
		>
			<ScrollAreaPrimitive.Viewport
				data-slot="scroll-area-viewport"
				className="senly-scroll-area__viewport"
			>
				{children}
			</ScrollAreaPrimitive.Viewport>
			<ScrollAreaPrimitive.Scrollbar
				orientation="vertical"
				className="senly-scroll-area__scrollbar"
			>
				<ScrollAreaPrimitive.Thumb className="senly-scroll-area__thumb" />
			</ScrollAreaPrimitive.Scrollbar>
			<ScrollAreaPrimitive.Scrollbar
				orientation="horizontal"
				className="senly-scroll-area__scrollbar"
			>
				<ScrollAreaPrimitive.Thumb className="senly-scroll-area__thumb" />
			</ScrollAreaPrimitive.Scrollbar>
			<ScrollAreaPrimitive.Corner />
		</ScrollAreaPrimitive.Root>
	);
});

export { ScrollArea };
