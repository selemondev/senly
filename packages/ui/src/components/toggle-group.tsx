"use client";

import { Toggle as TogglePrimitive } from "@base-ui/react/toggle";
import { ToggleGroup as ToggleGroupPrimitive } from "@base-ui/react/toggle-group";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

const ToggleGroup = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof ToggleGroupPrimitive>
>(function ToggleGroup({ className, ...props }, ref) {
	return (
		<ToggleGroupPrimitive
			ref={ref}
			data-slot="toggle-group"
			className={cn("senly-toggle-group", className)}
			{...props}
		/>
	);
});

const ToggleGroupItem = forwardRef<
	HTMLButtonElement,
	ComponentPropsWithoutRef<typeof TogglePrimitive>
>(function ToggleGroupItem({ className, ...props }, ref) {
	return (
		<TogglePrimitive
			ref={ref}
			data-slot="toggle-group-item"
			className={cn("senly-toggle-group__item", className)}
			{...props}
		/>
	);
});

export { ToggleGroup, ToggleGroupItem };
