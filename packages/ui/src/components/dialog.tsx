"use client";

import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { TOAST_AVOID_ATTRIBUTE } from "../lib/toast-lift";
import { cn } from "../lib/utils";
import { XIcon } from "./icons";

type DialogProps = ComponentPropsWithoutRef<typeof DialogPrimitive.Root>;

function Dialog(props: DialogProps) {
	return <DialogPrimitive.Root {...props} />;
}

const DialogTrigger = forwardRef<
	HTMLButtonElement,
	ComponentPropsWithoutRef<typeof DialogPrimitive.Trigger>
>(function DialogTrigger(props, ref) {
	return (
		<DialogPrimitive.Trigger ref={ref} data-slot="dialog-trigger" {...props} />
	);
});

const DialogClose = forwardRef<
	HTMLButtonElement,
	ComponentPropsWithoutRef<typeof DialogPrimitive.Close>
>(function DialogClose(props, ref) {
	return (
		<DialogPrimitive.Close ref={ref} data-slot="dialog-close" {...props} />
	);
});

type DialogContentProps = ComponentPropsWithoutRef<
	typeof DialogPrimitive.Popup
> & {
	showClose?: boolean;
	closeLabel?: string;
	/** Opens and closes with no animation, for surfaces summoned from the keyboard. */
	instant?: boolean;
};

const DialogContent = forwardRef<HTMLDivElement, DialogContentProps>(
	function DialogContent(
		{
			className,
			children,
			showClose = true,
			closeLabel = "Close",
			instant = false,
			...props
		},
		ref,
	) {
		return (
			<DialogPrimitive.Portal>
				<DialogPrimitive.Backdrop
					data-slot="dialog-backdrop"
					className="senly-dialog__backdrop"
					data-instant={instant ? "" : undefined}
				/>
				<DialogPrimitive.Popup
					ref={ref}
					data-slot="dialog-content"
					className={cn("senly-dialog", className)}
					data-instant={instant ? "" : undefined}
					{...props}
				>
					{children}
					{showClose ? (
						<DialogPrimitive.Close
							data-slot="dialog-close"
							className="senly-dialog__close"
							aria-label={closeLabel}
						>
							<XIcon />
						</DialogPrimitive.Close>
					) : null}
				</DialogPrimitive.Popup>
			</DialogPrimitive.Portal>
		);
	},
);

function DialogHeader({
	className,
	...props
}: ComponentPropsWithoutRef<"div">) {
	return (
		<div
			data-slot="dialog-header"
			className={cn("senly-dialog__header", className)}
			{...props}
		/>
	);
}

function DialogFooter({
	className,
	...props
}: ComponentPropsWithoutRef<"div">) {
	return (
		<div
			data-slot="dialog-footer"
			{...{ [TOAST_AVOID_ATTRIBUTE]: "" }}
			className={cn("senly-dialog__footer", className)}
			{...props}
		/>
	);
}

const DialogTitle = forwardRef<
	HTMLHeadingElement,
	ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(function DialogTitle({ className, ...props }, ref) {
	return (
		<DialogPrimitive.Title
			ref={ref}
			data-slot="dialog-title"
			className={cn("senly-dialog__title", className)}
			{...props}
		/>
	);
});

const DialogDescription = forwardRef<
	HTMLParagraphElement,
	ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(function DialogDescription({ className, ...props }, ref) {
	return (
		<DialogPrimitive.Description
			ref={ref}
			data-slot="dialog-description"
			className={cn("senly-dialog__description", className)}
			{...props}
		/>
	);
});

export type { DialogContentProps, DialogProps };
export {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
};
