"use client";

import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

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

function XIcon() {
	return (
		<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
			<path
				d="M12 4 4 12M4 4l8 8"
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinecap="round"
			/>
		</svg>
	);
}

type DialogContentProps = ComponentPropsWithoutRef<
	typeof DialogPrimitive.Popup
> & {
	showClose?: boolean;
};

const DialogContent = forwardRef<HTMLDivElement, DialogContentProps>(
	function DialogContent(
		{ className, children, showClose = true, ...props },
		ref,
	) {
		return (
			<DialogPrimitive.Portal>
				<DialogPrimitive.Backdrop
					data-slot="dialog-backdrop"
					className="senly-dialog__backdrop"
				/>
				<DialogPrimitive.Popup
					ref={ref}
					data-slot="dialog-content"
					className={cn("senly-dialog", className)}
					{...props}
				>
					{children}
					{showClose ? (
						<DialogPrimitive.Close
							data-slot="dialog-close"
							className="senly-dialog__close"
							aria-label="Close"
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
