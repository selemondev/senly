"use client";

import type { VariantProps } from "class-variance-authority";
import { cva } from "class-variance-authority";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

const alertVariants = cva("senly-alert", {
	variants: {
		variant: {
			default: "senly-alert--default",
			destructive: "senly-alert--destructive",
			warning: "senly-alert--warning",
		},
	},
	defaultVariants: {
		variant: "default",
	},
});

type AlertProps = ComponentPropsWithoutRef<"div"> &
	VariantProps<typeof alertVariants>;

const Alert = forwardRef<HTMLDivElement, AlertProps>(function Alert(
	{ className, variant = "default", ...props },
	ref,
) {
	return (
		<div
			ref={ref}
			role="alert"
			data-slot="alert"
			data-variant={variant}
			className={cn(alertVariants({ variant, className }))}
			{...props}
		/>
	);
});

const AlertTitle = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<"div">>(
	function AlertTitle({ className, ...props }, ref) {
		return (
			<div
				ref={ref}
				data-slot="alert-title"
				className={cn("senly-alert__title", className)}
				{...props}
			/>
		);
	},
);

const AlertDescription = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<"div">
>(function AlertDescription({ className, ...props }, ref) {
	return (
		<div
			ref={ref}
			data-slot="alert-description"
			className={cn("senly-alert__description", className)}
			{...props}
		/>
	);
});

export type { AlertProps };
export { Alert, AlertDescription, AlertTitle, alertVariants };
