"use client";

import { Collapsible as CollapsiblePrimitive } from "@base-ui/react/collapsible";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

const Collapsible = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof CollapsiblePrimitive.Root>
>(function Collapsible({ className, ...props }, ref) {
	return (
		<CollapsiblePrimitive.Root
			ref={ref}
			data-slot="collapsible"
			className={cn("senly-collapsible", className)}
			{...props}
		/>
	);
});

const CollapsibleTrigger = forwardRef<
	HTMLButtonElement,
	ComponentPropsWithoutRef<typeof CollapsiblePrimitive.Trigger>
>(function CollapsibleTrigger(props, ref) {
	return (
		<CollapsiblePrimitive.Trigger
			ref={ref}
			data-slot="collapsible-trigger"
			{...props}
		/>
	);
});

const CollapsibleContent = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof CollapsiblePrimitive.Panel>
>(function CollapsibleContent({ className, children, ...props }, ref) {
	return (
		<CollapsiblePrimitive.Panel
			ref={ref}
			data-slot="collapsible-content"
			className="senly-collapsible__panel"
			{...props}
		>
			<div className={cn("senly-collapsible__panel-inner", className)}>
				{children}
			</div>
		</CollapsiblePrimitive.Panel>
	);
});

export { Collapsible, CollapsibleContent, CollapsibleTrigger };
