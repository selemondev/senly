"use client";

import { AlertDialog as AlertDialogPrimitive } from "@base-ui/react/alert-dialog";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { TOAST_AVOID_ATTRIBUTE } from "../lib/toast-lift";
import { cn } from "../lib/utils";

type AlertDialogProps = ComponentPropsWithoutRef<
	typeof AlertDialogPrimitive.Root
>;

function AlertDialog(props: AlertDialogProps) {
	return <AlertDialogPrimitive.Root {...props} />;
}

const AlertDialogTrigger = forwardRef<
	HTMLButtonElement,
	ComponentPropsWithoutRef<typeof AlertDialogPrimitive.Trigger>
>(function AlertDialogTrigger(props, ref) {
	return (
		<AlertDialogPrimitive.Trigger
			ref={ref}
			data-slot="alert-dialog-trigger"
			{...props}
		/>
	);
});

const AlertDialogContent = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof AlertDialogPrimitive.Popup>
>(function AlertDialogContent({ className, children, ...props }, ref) {
	return (
		<AlertDialogPrimitive.Portal>
			<AlertDialogPrimitive.Backdrop
				data-slot="alert-dialog-backdrop"
				className="senly-dialog__backdrop"
			/>
			<AlertDialogPrimitive.Popup
				ref={ref}
				data-slot="alert-dialog-content"
				className={cn("senly-dialog", className)}
				{...props}
			>
				{children}
			</AlertDialogPrimitive.Popup>
		</AlertDialogPrimitive.Portal>
	);
});

function AlertDialogHeader({
	className,
	...props
}: ComponentPropsWithoutRef<"div">) {
	return (
		<div
			data-slot="alert-dialog-header"
			className={cn("senly-dialog__header", className)}
			{...props}
		/>
	);
}

function AlertDialogFooter({
	className,
	...props
}: ComponentPropsWithoutRef<"div">) {
	return (
		<div
			data-slot="alert-dialog-footer"
			{...{ [TOAST_AVOID_ATTRIBUTE]: "" }}
			className={cn("senly-dialog__footer", className)}
			{...props}
		/>
	);
}

const AlertDialogTitle = forwardRef<
	HTMLHeadingElement,
	ComponentPropsWithoutRef<typeof AlertDialogPrimitive.Title>
>(function AlertDialogTitle({ className, ...props }, ref) {
	return (
		<AlertDialogPrimitive.Title
			ref={ref}
			data-slot="alert-dialog-title"
			className={cn("senly-dialog__title", className)}
			{...props}
		/>
	);
});

const AlertDialogDescription = forwardRef<
	HTMLParagraphElement,
	ComponentPropsWithoutRef<typeof AlertDialogPrimitive.Description>
>(function AlertDialogDescription({ className, ...props }, ref) {
	return (
		<AlertDialogPrimitive.Description
			ref={ref}
			data-slot="alert-dialog-description"
			className={cn("senly-dialog__description", className)}
			{...props}
		/>
	);
});

const AlertDialogClose = forwardRef<
	HTMLButtonElement,
	ComponentPropsWithoutRef<typeof AlertDialogPrimitive.Close>
>(function AlertDialogClose(props, ref) {
	return (
		<AlertDialogPrimitive.Close
			ref={ref}
			data-slot="alert-dialog-close"
			{...props}
		/>
	);
});

export type { AlertDialogProps };
export {
	AlertDialog,
	AlertDialogClose,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
};
