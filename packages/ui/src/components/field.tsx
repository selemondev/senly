"use client";

import { Field as FieldPrimitive } from "@base-ui/react/field";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";
import { ErrorIcon } from "./icons";

const Field = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof FieldPrimitive.Root>
>(function Field({ className, ...props }, ref) {
	return (
		<FieldPrimitive.Root
			ref={ref}
			data-slot="field"
			className={cn("senly-field", className)}
			{...props}
		/>
	);
});

const FieldLabel = forwardRef<
	HTMLLabelElement,
	ComponentPropsWithoutRef<typeof FieldPrimitive.Label>
>(function FieldLabel({ className, ...props }, ref) {
	return (
		<FieldPrimitive.Label
			ref={ref}
			data-slot="field-label"
			className={cn("senly-field__label", className)}
			{...props}
		/>
	);
});

const FieldControl = forwardRef<
	HTMLInputElement,
	ComponentPropsWithoutRef<typeof FieldPrimitive.Control>
>(function FieldControl({ className, ...props }, ref) {
	return (
		<FieldPrimitive.Control
			ref={ref}
			data-slot="field-control"
			className={cn("senly-input", className)}
			{...props}
		/>
	);
});

const FieldDescription = forwardRef<
	HTMLParagraphElement,
	ComponentPropsWithoutRef<typeof FieldPrimitive.Description>
>(function FieldDescription({ className, ...props }, ref) {
	return (
		<FieldPrimitive.Description
			ref={ref}
			data-slot="field-description"
			className={cn("senly-field__description", className)}
			{...props}
		/>
	);
});

const FieldError = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof FieldPrimitive.Error>
>(function FieldError({ className, children, ...props }, ref) {
	return (
		<FieldPrimitive.Error
			ref={ref}
			data-slot="field-error"
			className={cn("senly-field__error", className)}
			{...props}
		>
			{children === undefined ? undefined : (
				<>
					<ErrorIcon className="senly-field__error-icon" />
					<span>{children}</span>
				</>
			)}
		</FieldPrimitive.Error>
	);
});

export { Field, FieldControl, FieldDescription, FieldError, FieldLabel };
