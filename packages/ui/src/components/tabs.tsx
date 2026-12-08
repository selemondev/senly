"use client";

import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

const Tabs = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof TabsPrimitive.Root>
>(function Tabs({ className, ...props }, ref) {
	return (
		<TabsPrimitive.Root
			ref={ref}
			data-slot="tabs"
			className={cn("senly-tabs", className)}
			{...props}
		/>
	);
});

const TabsList = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof TabsPrimitive.List>
>(function TabsList({ className, children, ...props }, ref) {
	return (
		<TabsPrimitive.List
			ref={ref}
			data-slot="tabs-list"
			className={cn("senly-tabs__list", className)}
			{...props}
		>
			<TabsPrimitive.Indicator
				data-slot="tabs-indicator"
				className="senly-tabs__indicator"
			/>
			{children}
		</TabsPrimitive.List>
	);
});

const TabsTrigger = forwardRef<
	HTMLButtonElement,
	ComponentPropsWithoutRef<typeof TabsPrimitive.Tab>
>(function TabsTrigger({ className, ...props }, ref) {
	return (
		<TabsPrimitive.Tab
			ref={ref}
			data-slot="tabs-trigger"
			className={cn("senly-tabs__trigger", className)}
			{...props}
		/>
	);
});

const TabsContent = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof TabsPrimitive.Panel>
>(function TabsContent({ className, ...props }, ref) {
	return (
		<TabsPrimitive.Panel
			ref={ref}
			data-slot="tabs-content"
			className={cn("senly-tabs__panel", className)}
			{...props}
		/>
	);
});

export { Tabs, TabsContent, TabsList, TabsTrigger };
