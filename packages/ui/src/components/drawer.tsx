"use client";

import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { TOAST_AVOID_ATTRIBUTE } from "../lib/toast-lift";
import { cn } from "../lib/utils";

type DrawerProps = ComponentPropsWithoutRef<typeof DialogPrimitive.Root>;

function Drawer(props: DrawerProps) {
	return <DialogPrimitive.Root {...props} />;
}

const DrawerTrigger = forwardRef<
	HTMLButtonElement,
	ComponentPropsWithoutRef<typeof DialogPrimitive.Trigger>
>(function DrawerTrigger(props, ref) {
	return (
		<DialogPrimitive.Trigger ref={ref} data-slot="drawer-trigger" {...props} />
	);
});

const DrawerClose = forwardRef<
	HTMLButtonElement,
	ComponentPropsWithoutRef<typeof DialogPrimitive.Close>
>(function DrawerClose(props, ref) {
	return (
		<DialogPrimitive.Close ref={ref} data-slot="drawer-close" {...props} />
	);
});

const DrawerContent = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof DialogPrimitive.Popup>
>(function DrawerContent({ className, children, ...props }, ref) {
	return (
		<DialogPrimitive.Portal>
			<DialogPrimitive.Backdrop
				data-slot="drawer-backdrop"
				className="senly-drawer__backdrop"
			/>
			<DialogPrimitive.Popup
				ref={ref}
				data-slot="drawer-content"
				className={cn("senly-drawer", className)}
				{...props}
			>
				<div className="senly-drawer__handle" aria-hidden="true" />
				{children}
			</DialogPrimitive.Popup>
		</DialogPrimitive.Portal>
	);
});

function DrawerHeader({
	className,
	...props
}: ComponentPropsWithoutRef<"div">) {
	return (
		<div
			data-slot="drawer-header"
			className={cn("senly-drawer__header", className)}
			{...props}
		/>
	);
}

function DrawerFooter({
	className,
	...props
}: ComponentPropsWithoutRef<"div">) {
	return (
		<div
			data-slot="drawer-footer"
			{...{ [TOAST_AVOID_ATTRIBUTE]: "" }}
			className={cn("senly-drawer__footer", className)}
			{...props}
		/>
	);
}

const DrawerTitle = forwardRef<
	HTMLHeadingElement,
	ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(function DrawerTitle({ className, ...props }, ref) {
	return (
		<DialogPrimitive.Title
			ref={ref}
			data-slot="drawer-title"
			className={cn("senly-drawer__title", className)}
			{...props}
		/>
	);
});

const DrawerDescription = forwardRef<
	HTMLParagraphElement,
	ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(function DrawerDescription({ className, ...props }, ref) {
	return (
		<DialogPrimitive.Description
			ref={ref}
			data-slot="drawer-description"
			className={cn("senly-drawer__description", className)}
			{...props}
		/>
	);
});

export type { DrawerProps };
export {
	Drawer,
	DrawerClose,
	DrawerContent,
	DrawerDescription,
	DrawerFooter,
	DrawerHeader,
	DrawerTitle,
	DrawerTrigger,
};
