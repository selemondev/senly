"use client";

import { NumberField as NumberFieldPrimitive } from "@base-ui/react/number-field";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

function MinusIcon() {
	return (
		<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
			<path
				d="M4 8h8"
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinecap="round"
			/>
		</svg>
	);
}

function PlusIcon() {
	return (
		<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
			<path
				d="M8 4v8M4 8h8"
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinecap="round"
			/>
		</svg>
	);
}

const NumberField = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof NumberFieldPrimitive.Root>
>(function NumberField({ className, ...props }, ref) {
	return (
		<NumberFieldPrimitive.Root
			ref={ref}
			data-slot="number-field"
			className={cn("senly-number-field", className)}
			{...props}
		>
			<NumberFieldPrimitive.Group className="senly-number-field__group">
				<NumberFieldPrimitive.Decrement
					className="senly-number-field__button"
					aria-label="Decrease"
				>
					<MinusIcon />
				</NumberFieldPrimitive.Decrement>
				<NumberFieldPrimitive.Input
					data-slot="number-field-input"
					className="senly-number-field__input"
				/>
				<NumberFieldPrimitive.Increment
					className="senly-number-field__button"
					aria-label="Increase"
				>
					<PlusIcon />
				</NumberFieldPrimitive.Increment>
			</NumberFieldPrimitive.Group>
		</NumberFieldPrimitive.Root>
	);
});

export { NumberField };
