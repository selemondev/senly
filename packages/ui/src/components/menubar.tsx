"use client";

import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { Menubar as MenubarPrimitive } from "@base-ui/react/menubar";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

const Menubar = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof MenubarPrimitive>
>(function Menubar({ className, ...props }, ref) {
	return (
		<MenubarPrimitive
			ref={ref}
			data-slot="menubar"
			className={cn("senly-menubar", className)}
			{...props}
		/>
	);
});

function MenubarMenu(
	props: ComponentPropsWithoutRef<typeof MenuPrimitive.Root>,
) {
	return <MenuPrimitive.Root {...props} />;
}

const MenubarTrigger = forwardRef<
	HTMLButtonElement,
	ComponentPropsWithoutRef<typeof MenuPrimitive.Trigger>
>(function MenubarTrigger({ className, ...props }, ref) {
	return (
		<MenuPrimitive.Trigger
			ref={ref}
			data-slot="menubar-trigger"
			className={cn("senly-menubar__trigger", className)}
			{...props}
		/>
	);
});

const MenubarContent = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof MenuPrimitive.Popup>
>(function MenubarContent({ className, ...props }, ref) {
	return (
		<MenuPrimitive.Portal>
			<MenuPrimitive.Positioner
				className="senly-menu__positioner"
				side="bottom"
				align="start"
				sideOffset={6}
			>
				<MenuPrimitive.Popup
					ref={ref}
					data-slot="menubar-content"
					className={cn("senly-menu", className)}
					{...props}
				/>
			</MenuPrimitive.Positioner>
		</MenuPrimitive.Portal>
	);
});

type MenubarItemProps = ComponentPropsWithoutRef<typeof MenuPrimitive.Item> & {
	variant?: "default" | "destructive";
};

const MenubarItem = forwardRef<HTMLDivElement, MenubarItemProps>(
	function MenubarItem({ className, variant = "default", ...props }, ref) {
		return (
			<MenuPrimitive.Item
				ref={ref}
				data-slot="menubar-item"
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

const MenubarGroup = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof MenuPrimitive.Group>
>(function MenubarGroup(props, ref) {
	return <MenuPrimitive.Group ref={ref} data-slot="menubar-group" {...props} />;
});

const MenubarSeparator = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof MenuPrimitive.Separator>
>(function MenubarSeparator({ className, ...props }, ref) {
	return (
		<MenuPrimitive.Separator
			ref={ref}
			data-slot="menubar-separator"
			className={cn("senly-menu__separator", className)}
			{...props}
		/>
	);
});

function MenubarLabel({
	className,
	...props
}: ComponentPropsWithoutRef<"div">) {
	return (
		<div
			data-slot="menubar-label"
			className={cn("senly-menu__label", className)}
			{...props}
		/>
	);
}

function MenubarShortcut({
	className,
	...props
}: ComponentPropsWithoutRef<"span">) {
	return (
		<span
			data-slot="menubar-shortcut"
			className={cn("senly-menu__shortcut", className)}
			{...props}
		/>
	);
}

export type { MenubarItemProps };
export {
	Menubar,
	MenubarContent,
	MenubarGroup,
	MenubarItem,
	MenubarLabel,
	MenubarMenu,
	MenubarSeparator,
	MenubarShortcut,
	MenubarTrigger,
};
