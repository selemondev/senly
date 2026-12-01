"use client";

import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";
import { CheckIcon } from "./icons";

type DropdownMenuProps = ComponentPropsWithoutRef<typeof MenuPrimitive.Root>;

function DropdownMenu(props: DropdownMenuProps) {
	return <MenuPrimitive.Root {...props} />;
}

const DropdownMenuTrigger = forwardRef<
	HTMLButtonElement,
	ComponentPropsWithoutRef<typeof MenuPrimitive.Trigger>
>(function DropdownMenuTrigger(props, ref) {
	return (
		<MenuPrimitive.Trigger
			ref={ref}
			data-slot="dropdown-menu-trigger"
			{...props}
		/>
	);
});

type DropdownMenuContentProps = ComponentPropsWithoutRef<
	typeof MenuPrimitive.Popup
> & {
	side?: MenuPrimitive.Positioner.Props["side"];
	align?: MenuPrimitive.Positioner.Props["align"];
	sideOffset?: number;
};

const DropdownMenuContent = forwardRef<
	HTMLDivElement,
	DropdownMenuContentProps
>(function DropdownMenuContent(
	{ className, side = "bottom", align = "start", sideOffset = 6, ...props },
	ref,
) {
	return (
		<MenuPrimitive.Portal>
			<MenuPrimitive.Positioner
				className="senly-menu__positioner"
				side={side}
				align={align}
				sideOffset={sideOffset}
			>
				<MenuPrimitive.Popup
					ref={ref}
					data-slot="dropdown-menu-content"
					className={cn("senly-menu", className)}
					{...props}
				/>
			</MenuPrimitive.Positioner>
		</MenuPrimitive.Portal>
	);
});

type DropdownMenuItemProps = ComponentPropsWithoutRef<
	typeof MenuPrimitive.Item
> & {
	variant?: "default" | "destructive";
};

const DropdownMenuItem = forwardRef<HTMLDivElement, DropdownMenuItemProps>(
	function DropdownMenuItem({ className, variant = "default", ...props }, ref) {
		return (
			<MenuPrimitive.Item
				ref={ref}
				data-slot="dropdown-menu-item"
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

const DropdownMenuCheckboxItem = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof MenuPrimitive.CheckboxItem>
>(function DropdownMenuCheckboxItem({ className, children, ...props }, ref) {
	return (
		<MenuPrimitive.CheckboxItem
			ref={ref}
			data-slot="dropdown-menu-checkbox-item"
			className={cn("senly-menu__item", className)}
			{...props}
		>
			<MenuPrimitive.CheckboxItemIndicator
				keepMounted
				className="senly-menu__checkbox"
			>
				<CheckIcon />
			</MenuPrimitive.CheckboxItemIndicator>
			{children}
		</MenuPrimitive.CheckboxItem>
	);
});

const DropdownMenuRadioGroup = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof MenuPrimitive.RadioGroup>
>(function DropdownMenuRadioGroup(props, ref) {
	return (
		<MenuPrimitive.RadioGroup
			ref={ref}
			data-slot="dropdown-menu-radio-group"
			{...props}
		/>
	);
});

const DropdownMenuRadioItem = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof MenuPrimitive.RadioItem>
>(function DropdownMenuRadioItem({ className, children, ...props }, ref) {
	return (
		<MenuPrimitive.RadioItem
			ref={ref}
			data-slot="dropdown-menu-radio-item"
			className={cn("senly-menu__item", className)}
			{...props}
		>
			{children}
			<MenuPrimitive.RadioItemIndicator className="senly-menu__indicator">
				<CheckIcon />
			</MenuPrimitive.RadioItemIndicator>
		</MenuPrimitive.RadioItem>
	);
});

const DropdownMenuGroup = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof MenuPrimitive.Group>
>(function DropdownMenuGroup(props, ref) {
	return (
		<MenuPrimitive.Group ref={ref} data-slot="dropdown-menu-group" {...props} />
	);
});

const DropdownMenuSeparator = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof MenuPrimitive.Separator>
>(function DropdownMenuSeparator({ className, ...props }, ref) {
	return (
		<MenuPrimitive.Separator
			ref={ref}
			data-slot="dropdown-menu-separator"
			className={cn("senly-menu__separator", className)}
			{...props}
		/>
	);
});

function DropdownMenuLabel({
	className,
	...props
}: ComponentPropsWithoutRef<"div">) {
	return (
		<div
			data-slot="dropdown-menu-label"
			className={cn("senly-menu__label", className)}
			{...props}
		/>
	);
}

function DropdownMenuShortcut({
	className,
	...props
}: ComponentPropsWithoutRef<"span">) {
	return (
		<span
			data-slot="dropdown-menu-shortcut"
			className={cn("senly-menu__shortcut", className)}
			{...props}
		/>
	);
}

export type {
	DropdownMenuContentProps,
	DropdownMenuItemProps,
	DropdownMenuProps,
};
export {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuShortcut,
	DropdownMenuTrigger,
};
