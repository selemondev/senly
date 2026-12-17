"use client";

import { Field as FieldPrimitive } from "@base-ui/react/field";
import type { ComponentPropsWithoutRef } from "react";
import { createContext, forwardRef, useContext } from "react";

import { cn } from "../lib/utils";
import { ErrorIcon } from "./icons";

const FieldRequiredContext = createContext(false);

const useFieldRequired = (): boolean => useContext(FieldRequiredContext);

type FieldProps = ComponentPropsWithoutRef<typeof FieldPrimitive.Root> & {
	required?: boolean;
};

const Field = forwardRef<HTMLDivElement, FieldProps>(function Field(
	{ className, required = false, ...props },
	ref,
) {
	return (
		<FieldRequiredContext.Provider value={required}>
			<FieldPrimitive.Root
				ref={ref}
				data-slot="field"
				data-required={required || undefined}
				className={cn("senly-field", className)}
				{...props}
			/>
		</FieldRequiredContext.Provider>
	);
});

type FieldLabelProps = ComponentPropsWithoutRef<typeof FieldPrimitive.Label> & {
	required?: boolean;
};

const FieldLabel = forwardRef<HTMLLabelElement, FieldLabelProps>(
	function FieldLabel({ className, required, children, ...props }, ref) {
		const fieldRequired = useFieldRequired();
		return (
			<FieldPrimitive.Label
				ref={ref}
				data-slot="field-label"
				className={cn("senly-field__label", className)}
				{...props}
			>
				{children}
				{(required ?? fieldRequired) ? (
					<span className="senly-field__required" aria-hidden="true">
						*
					</span>
				) : null}
			</FieldPrimitive.Label>
		);
	},
);

const FieldControl = forwardRef<
	HTMLInputElement,
	ComponentPropsWithoutRef<typeof FieldPrimitive.Control>
>(function FieldControl({ className, ...props }, ref) {
	const required = useFieldRequired();
	return (
		<FieldPrimitive.Control
			ref={ref}
			data-slot="field-control"
			aria-required={required || undefined}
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

export type { FieldLabelProps, FieldProps };
export {
	Field,
	FieldControl,
	FieldDescription,
	FieldError,
	FieldLabel,
	useFieldRequired,
};
