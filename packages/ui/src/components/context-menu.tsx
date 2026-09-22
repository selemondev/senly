"use client";

import { ContextMenu as ContextMenuPrimitive } from "@base-ui/react/context-menu";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

type ContextMenuProps = ComponentPropsWithoutRef<
	typeof ContextMenuPrimitive.Root
>;

function ContextMenu(props: ContextMenuProps) {
	return <ContextMenuPrimitive.Root {...props} />;
}

const ContextMenuTrigger = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof ContextMenuPrimitive.Trigger>
>(function ContextMenuTrigger(props, ref) {
	return (
		<ContextMenuPrimitive.Trigger
			ref={ref}
			data-slot="context-menu-trigger"
			{...props}
		/>
	);
});

const ContextMenuContent = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof ContextMenuPrimitive.Popup>
>(function ContextMenuContent({ className, ...props }, ref) {
	return (
		<ContextMenuPrimitive.Portal>
			<ContextMenuPrimitive.Positioner className="senly-menu__positioner">
				<ContextMenuPrimitive.Popup
					ref={ref}
					data-slot="context-menu-content"
					className={cn("senly-menu", className)}
					{...props}
				/>
			</ContextMenuPrimitive.Positioner>
		</ContextMenuPrimitive.Portal>
	);
});

type ContextMenuItemProps = ComponentPropsWithoutRef<
	typeof ContextMenuPrimitive.Item
> & {
	variant?: "default" | "destructive";
};

const ContextMenuItem = forwardRef<HTMLDivElement, ContextMenuItemProps>(
	function ContextMenuItem({ className, variant = "default", ...props }, ref) {
		return (
			<ContextMenuPrimitive.Item
				ref={ref}
				data-slot="context-menu-item"
				data-variant={variant}
				className={cn(
					"senly-menu__item",
					variant === "destructive" && "senly-menu__item--destructive",
					className,
				)}
				{...props}
			/>
		);
	},
);

const ContextMenuGroup = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof ContextMenuPrimitive.Group>
>(function ContextMenuGroup(props, ref) {
	return (
		<ContextMenuPrimitive.Group
			ref={ref}
			data-slot="context-menu-group"
			{...props}
		/>
	);
});

const ContextMenuSeparator = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof ContextMenuPrimitive.Separator>
>(function ContextMenuSeparator({ className, ...props }, ref) {
	return (
		<ContextMenuPrimitive.Separator
			ref={ref}
			data-slot="context-menu-separator"
			className={cn("senly-menu__separator", className)}
			{...props}
		/>
	);
});

function ContextMenuLabel({
	className,
	...props
}: ComponentPropsWithoutRef<"div">) {
	return (
		<div
			data-slot="context-menu-label"
			className={cn("senly-menu__label", className)}
			{...props}
		/>
	);
}

function ContextMenuShortcut({
	className,
	...props
}: ComponentPropsWithoutRef<"span">) {
	return (
		<span
			data-slot="context-menu-shortcut"
			className={cn("senly-menu__shortcut", className)}
			{...props}
		/>
	);
}

export type { ContextMenuItemProps, ContextMenuProps };
export {
	ContextMenu,
	ContextMenuContent,
	ContextMenuGroup,
	ContextMenuItem,
	ContextMenuLabel,
	ContextMenuSeparator,
	ContextMenuShortcut,
	ContextMenuTrigger,
};
