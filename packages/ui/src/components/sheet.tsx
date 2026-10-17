"use client";

import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { TOAST_AVOID_ATTRIBUTE } from "../lib/toast-lift";
import { cn } from "../lib/utils";
import { XIcon } from "./icons";

type SheetSide = "top" | "right" | "bottom" | "left";

type SheetProps = ComponentPropsWithoutRef<typeof DialogPrimitive.Root>;

function Sheet(props: SheetProps) {
	return <DialogPrimitive.Root {...props} />;
}

const SheetTrigger = forwardRef<
	HTMLButtonElement,
	ComponentPropsWithoutRef<typeof DialogPrimitive.Trigger>
>(function SheetTrigger(props, ref) {
	return (
		<DialogPrimitive.Trigger ref={ref} data-slot="sheet-trigger" {...props} />
	);
});

const SheetClose = forwardRef<
	HTMLButtonElement,
	ComponentPropsWithoutRef<typeof DialogPrimitive.Close>
>(function SheetClose(props, ref) {
	return <DialogPrimitive.Close ref={ref} data-slot="sheet-close" {...props} />;
});

type SheetContentProps = ComponentPropsWithoutRef<
	typeof DialogPrimitive.Popup
> & {
	side?: SheetSide;
	showClose?: boolean;
};

const SheetContent = forwardRef<HTMLDivElement, SheetContentProps>(
	function SheetContent(
		{ className, side = "right", children, showClose = true, ...props },
		ref,
	) {
		return (
			<DialogPrimitive.Portal>
				<DialogPrimitive.Backdrop
					data-slot="sheet-backdrop"
					className="senly-sheet__backdrop"
				/>
				<DialogPrimitive.Popup
					ref={ref}
					data-slot="sheet-content"
					data-side={side}
					className={cn("senly-sheet", `senly-sheet--${side}`, className)}
					{...props}
				>
					{children}
					{showClose ? (
						<DialogPrimitive.Close
							data-slot="sheet-close"
							className="senly-sheet__close"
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

function SheetHeader({ className, ...props }: ComponentPropsWithoutRef<"div">) {
	return (
		<div
			data-slot="sheet-header"
			className={cn("senly-sheet__header", className)}
			{...props}
		/>
	);
}

function SheetFooter({ className, ...props }: ComponentPropsWithoutRef<"div">) {
	return (
		<div
			data-slot="sheet-footer"
			{...{ [TOAST_AVOID_ATTRIBUTE]: "" }}
			className={cn("senly-sheet__footer", className)}
			{...props}
		/>
	);
}

const SheetTitle = forwardRef<
	HTMLHeadingElement,
	ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(function SheetTitle({ className, ...props }, ref) {
	return (
		<DialogPrimitive.Title
			ref={ref}
			data-slot="sheet-title"
			className={cn("senly-sheet__title", className)}
			{...props}
		/>
	);
});

const SheetDescription = forwardRef<
	HTMLParagraphElement,
	ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(function SheetDescription({ className, ...props }, ref) {
	return (
		<DialogPrimitive.Description
			ref={ref}
			data-slot="sheet-description"
			className={cn("senly-sheet__description", className)}
			{...props}
		/>
	);
});

export type { SheetContentProps, SheetProps, SheetSide };
export {
	Sheet,
	SheetClose,
	SheetContent,
	SheetDescription,
	SheetFooter,
	SheetHeader,
	SheetTitle,
	SheetTrigger,
};
