"use client";

import { Toolbar as ToolbarPrimitive } from "@base-ui/react/toolbar";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

const Toolbar = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof ToolbarPrimitive.Root>
>(function Toolbar({ className, ...props }, ref) {
	return (
		<ToolbarPrimitive.Root
			ref={ref}
			data-slot="toolbar"
			className={cn("senly-toolbar", className)}
			{...props}
		/>
	);
});

const ToolbarButton = forwardRef<
	HTMLButtonElement,
	ComponentPropsWithoutRef<typeof ToolbarPrimitive.Button>
>(function ToolbarButton({ className, ...props }, ref) {
	return (
		<ToolbarPrimitive.Button
			ref={ref}
			data-slot="toolbar-button"
			className={cn("senly-toolbar__button", className)}
			{...props}
		/>
	);
});

const ToolbarGroup = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof ToolbarPrimitive.Group>
>(function ToolbarGroup({ className, ...props }, ref) {
	return (
		<ToolbarPrimitive.Group
			ref={ref}
			data-slot="toolbar-group"
			className={cn("senly-toolbar__group", className)}
			{...props}
		/>
	);
});

const ToolbarLink = forwardRef<
	HTMLAnchorElement,
	ComponentPropsWithoutRef<typeof ToolbarPrimitive.Link>
>(function ToolbarLink({ className, ...props }, ref) {
	return (
		<ToolbarPrimitive.Link
			ref={ref}
			data-slot="toolbar-link"
			className={cn("senly-toolbar__link", className)}
			{...props}
		/>
	);
});

const ToolbarSeparator = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof ToolbarPrimitive.Separator>
>(function ToolbarSeparator({ className, ...props }, ref) {
	return (
		<ToolbarPrimitive.Separator
			ref={ref}
			data-slot="toolbar-separator"
			className={cn("senly-toolbar__separator", className)}
			{...props}
		/>
	);
});

export { Toolbar, ToolbarButton, ToolbarGroup, ToolbarLink, ToolbarSeparator };
