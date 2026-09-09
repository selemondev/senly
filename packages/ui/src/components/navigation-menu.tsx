"use client";

import { NavigationMenu as NavigationMenuPrimitive } from "@base-ui/react/navigation-menu";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

function ChevronIcon() {
	return (
		<svg
			viewBox="0 0 16 16"
			fill="none"
			aria-hidden="true"
			className="senly-nav-menu__icon"
		>
			<path
				d="m4 6 4 4 4-4"
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}

const NavigationMenu = forwardRef<
	HTMLElement,
	ComponentPropsWithoutRef<typeof NavigationMenuPrimitive.Root>
>(function NavigationMenu({ className, children, ...props }, ref) {
	return (
		<NavigationMenuPrimitive.Root
			ref={ref}
			data-slot="navigation-menu"
			className={cn("senly-nav-menu", className)}
			{...props}
		>
			{children}
			<NavigationMenuPrimitive.Portal>
				<NavigationMenuPrimitive.Positioner
					className="senly-nav-menu__positioner"
					align="start"
					sideOffset={8}
				>
					<NavigationMenuPrimitive.Popup className="senly-nav-menu__popup">
						<NavigationMenuPrimitive.Viewport className="senly-nav-menu__viewport" />
					</NavigationMenuPrimitive.Popup>
				</NavigationMenuPrimitive.Positioner>
			</NavigationMenuPrimitive.Portal>
		</NavigationMenuPrimitive.Root>
	);
});

const NavigationMenuList = forwardRef<
	HTMLUListElement,
	ComponentPropsWithoutRef<typeof NavigationMenuPrimitive.List>
>(function NavigationMenuList({ className, ...props }, ref) {
	return (
		<NavigationMenuPrimitive.List
			ref={ref}
			data-slot="navigation-menu-list"
			className={cn("senly-nav-menu__list", className)}
			{...props}
		/>
	);
});

const NavigationMenuItem = forwardRef<
	HTMLLIElement,
	ComponentPropsWithoutRef<typeof NavigationMenuPrimitive.Item>
>(function NavigationMenuItem({ className, ...props }, ref) {
	return (
		<NavigationMenuPrimitive.Item
			ref={ref}
			data-slot="navigation-menu-item"
			className={cn("senly-nav-menu__item", className)}
			{...props}
		/>
	);
});

const NavigationMenuTrigger = forwardRef<
	HTMLButtonElement,
	ComponentPropsWithoutRef<typeof NavigationMenuPrimitive.Trigger>
>(function NavigationMenuTrigger({ className, children, ...props }, ref) {
	return (
		<NavigationMenuPrimitive.Trigger
			ref={ref}
			data-slot="navigation-menu-trigger"
			className={cn("senly-nav-menu__trigger", className)}
			{...props}
		>
			{children}
			<ChevronIcon />
		</NavigationMenuPrimitive.Trigger>
	);
});

const NavigationMenuContent = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof NavigationMenuPrimitive.Content>
>(function NavigationMenuContent({ className, ...props }, ref) {
	return (
		<NavigationMenuPrimitive.Content
			ref={ref}
			data-slot="navigation-menu-content"
			className={cn("senly-nav-menu__content", className)}
			{...props}
		/>
	);
});

const NavigationMenuLink = forwardRef<
	HTMLAnchorElement,
	ComponentPropsWithoutRef<typeof NavigationMenuPrimitive.Link>
>(function NavigationMenuLink({ className, ...props }, ref) {
	return (
		<NavigationMenuPrimitive.Link
			ref={ref}
			data-slot="navigation-menu-link"
			className={cn("senly-nav-menu__link", className)}
			{...props}
		/>
	);
});

export {
	NavigationMenu,
	NavigationMenuContent,
	NavigationMenuItem,
	NavigationMenuLink,
	NavigationMenuList,
	NavigationMenuTrigger,
};
