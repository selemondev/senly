"use client";

import { Accordion as AccordionPrimitive } from "@base-ui/react/accordion";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

function ChevronIcon() {
	return (
		<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
			<path
				d="m4 6 4 4 4-4"
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}

const Accordion = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof AccordionPrimitive.Root>
>(function Accordion({ className, ...props }, ref) {
	return (
		<AccordionPrimitive.Root
			ref={ref}
			data-slot="accordion"
			className={cn("senly-accordion", className)}
			{...props}
		/>
	);
});

const AccordionItem = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof AccordionPrimitive.Item>
>(function AccordionItem({ className, ...props }, ref) {
	return (
		<AccordionPrimitive.Item
			ref={ref}
			data-slot="accordion-item"
			className={cn("senly-accordion__item", className)}
			{...props}
		/>
	);
});

const AccordionTrigger = forwardRef<
	HTMLButtonElement,
	ComponentPropsWithoutRef<typeof AccordionPrimitive.Trigger>
>(function AccordionTrigger({ className, children, ...props }, ref) {
	return (
		<AccordionPrimitive.Header className="senly-accordion__header">
			<AccordionPrimitive.Trigger
				ref={ref}
				data-slot="accordion-trigger"
				className={cn("senly-accordion__trigger", className)}
				{...props}
			>
				{children}
				<span className="senly-accordion__icon">
					<ChevronIcon />
				</span>
			</AccordionPrimitive.Trigger>
		</AccordionPrimitive.Header>
	);
});

const AccordionContent = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof AccordionPrimitive.Panel>
>(function AccordionContent({ className, children, ...props }, ref) {
	return (
		<AccordionPrimitive.Panel
			ref={ref}
			data-slot="accordion-content"
			className="senly-accordion__panel"
			{...props}
		>
			<div className={cn("senly-accordion__panel-inner", className)}>
				{children}
			</div>
		</AccordionPrimitive.Panel>
	);
});

export { Accordion, AccordionContent, AccordionItem, AccordionTrigger };
