"use client";

import { NumberField as NumberFieldPrimitive } from "@base-ui/react/number-field";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";
import { useFieldRequired } from "./field";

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

type NumberFieldProps = ComponentPropsWithoutRef<
	typeof NumberFieldPrimitive.Root
> & {
	placeholder?: string;
};

const NumberField = forwardRef<HTMLDivElement, NumberFieldProps>(
	function NumberField({ className, placeholder, ...props }, ref) {
		const required = useFieldRequired();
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
						aria-required={required || undefined}
						placeholder={placeholder}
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
	},
);

export type { NumberFieldProps };
export { NumberField };
