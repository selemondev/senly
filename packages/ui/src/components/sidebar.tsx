"use client";

import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import type { ComponentPropsWithoutRef, MouseEvent } from "react";
import { createContext, forwardRef, useContext, useState } from "react";

import { TOAST_AVOID_ATTRIBUTE } from "../lib/toast-lift";
import { cn } from "../lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip";

interface SidebarContextValue {
	open: boolean;
	setOpen: (open: boolean) => void;
	toggle: () => void;
}

const SidebarContext = createContext<SidebarContextValue | null>(null);

function useSidebar(): SidebarContextValue {
	const context = useContext(SidebarContext);
	if (!context) {
		throw new Error("useSidebar must be used within a <SidebarProvider>");
	}
	return context;
}

function MenuIcon() {
	return (
		<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
			<path
				d="M2 4h12M2 8h12M2 12h12"
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinecap="round"
			/>
		</svg>
	);
}

type SidebarProviderProps = ComponentPropsWithoutRef<"div"> & {
	defaultOpen?: boolean;
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
};

function SidebarProvider({
	defaultOpen = true,
	open: openProp,
	onOpenChange,
	className,
	children,
	...props
}: SidebarProviderProps) {
	const [openState, setOpenState] = useState(defaultOpen);
	const open = openProp ?? openState;
	const setOpen = (next: boolean) => {
		if (onOpenChange) onOpenChange(next);
		else setOpenState(next);
	};
	return (
		<SidebarContext.Provider
			value={{ open, setOpen, toggle: () => setOpen(!open) }}
		>
			<div
				data-slot="sidebar-provider"
				data-state={open ? "expanded" : "collapsed"}
				className={cn("senly-sidebar-provider", className)}
				{...props}
			>
				{children}
			</div>
		</SidebarContext.Provider>
	);
}

type SidebarProps = ComponentPropsWithoutRef<"aside"> & {
	side?: "left" | "right";
	collapsible?: "offcanvas" | "icon";
};

const Sidebar = forwardRef<HTMLElement, SidebarProps>(function Sidebar(
	{ side = "left", collapsible = "offcanvas", className, ...props },
	ref,
) {
	const { open } = useSidebar();
	return (
		<aside
			ref={ref}
			data-slot="sidebar"
			data-side={side}
			data-state={open ? "expanded" : "collapsed"}
			data-collapsible={collapsible}
			className={cn("senly-sidebar", className)}
			inert={!open && collapsible === "offcanvas"}
			{...props}
		/>
	);
});

const SidebarTrigger = forwardRef<
	HTMLButtonElement,
	ComponentPropsWithoutRef<"button">
>(function SidebarTrigger({ className, onClick, ...props }, ref) {
	const { toggle } = useSidebar();
	return (
		<button
			ref={ref}
			type="button"
			data-slot="sidebar-trigger"
			className={cn("senly-sidebar__trigger", className)}
			onClick={(event: MouseEvent<HTMLButtonElement>) => {
				onClick?.(event);
				toggle();
			}}
			aria-label="Toggle sidebar"
			{...props}
		>
			<MenuIcon />
		</button>
	);
});

function makeDiv(slot: string, base: string) {
	return forwardRef<HTMLDivElement, ComponentPropsWithoutRef<"div">>(
		function SidebarPart({ className, ...props }, ref) {
			return (
				<div
					ref={ref}
					data-slot={slot}
					className={cn(base, className)}
					{...props}
				/>
			);
		},
	);
}

const SidebarHeader = makeDiv("sidebar-header", "senly-sidebar__header");

type SidebarContentProps = ComponentPropsWithoutRef<"div"> & {
	density?: "default" | "compact";
};

const SidebarContent = forwardRef<HTMLDivElement, SidebarContentProps>(
	function SidebarContent({ className, density = "default", ...props }, ref) {
		return (
			<div
				ref={ref}
				data-slot="sidebar-content"
				data-density={density === "compact" ? "compact" : undefined}
				className={cn("senly-sidebar__content", className)}
				{...props}
			/>
		);
	},
);

const SidebarFooter = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<"div">
>(function SidebarFooter({ className, ...props }, ref) {
	return (
		<div
			ref={ref}
			data-slot="sidebar-footer"
			{...{ [TOAST_AVOID_ATTRIBUTE]: "" }}
			className={cn("senly-sidebar__footer", className)}
			{...props}
		/>
	);
});

type SidebarGroupProps = ComponentPropsWithoutRef<"div"> & {
	pinned?: boolean;
};

const SidebarGroup = forwardRef<HTMLDivElement, SidebarGroupProps>(
	function SidebarGroup({ className, pinned = false, ...props }, ref) {
		return (
			<div
				ref={ref}
				data-slot="sidebar-group"
				data-pinned={pinned ? "" : undefined}
				className={cn("senly-sidebar__group", className)}
				{...props}
			/>
		);
	},
);

const SidebarGroupLabel = makeDiv(
	"sidebar-group-label",
	"senly-sidebar__group-label",
);
const SidebarInset = makeDiv("sidebar-inset", "senly-sidebar__inset");
const SidebarSeparator = makeDiv(
	"sidebar-separator",
	"senly-sidebar__separator",
);

const SidebarMenu = forwardRef<
	HTMLUListElement,
	ComponentPropsWithoutRef<"ul">
>(function SidebarMenu({ className, ...props }, ref) {
	return (
		<ul
			ref={ref}
			data-slot="sidebar-menu"
			className={cn("senly-sidebar__menu", className)}
			{...props}
		/>
	);
});

const SidebarMenuItem = forwardRef<
	HTMLLIElement,
	ComponentPropsWithoutRef<"li">
>(function SidebarMenuItem({ className, ...props }, ref) {
	return (
		<li
			ref={ref}
			data-slot="sidebar-menu-item"
			className={cn("senly-sidebar__menu-item", className)}
			{...props}
		/>
	);
});

type SidebarMenuButtonProps = ComponentPropsWithoutRef<"button"> & {
	isActive?: boolean;
	render?: useRender.RenderProp;
	tooltip?: string;
};

const SidebarMenuButton = forwardRef<HTMLElement, SidebarMenuButtonProps>(
	function SidebarMenuButton(
		{ className, isActive, render, tooltip, ...props },
		ref,
	) {
		const collapsed = useContext(SidebarContext)?.open === false;
		const iconOnly = collapsed && tooltip !== undefined;
		const button = useRender({
			defaultTagName: "button",
			render,
			ref,
			props: mergeProps(
				{
					type: render ? undefined : "button",
					className: cn("senly-sidebar__menu-button", className),
					"data-slot": "sidebar-menu-button",
					"data-active": isActive ? "true" : undefined,
					"aria-label": iconOnly ? tooltip : undefined,
				},
				props,
			),
		});
		if (!iconOnly) return button;
		return (
			<Tooltip>
				<TooltipTrigger render={button} />
				<TooltipContent side="right">{tooltip}</TooltipContent>
			</Tooltip>
		);
	},
);

export type {
	SidebarContentProps,
	SidebarGroupProps,
	SidebarMenuButtonProps,
	SidebarProps,
	SidebarProviderProps,
};
export {
	Sidebar,
	SidebarContent,
	SidebarFooter,
	SidebarGroup,
	SidebarGroupLabel,
	SidebarHeader,
	SidebarInset,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarProvider,
	SidebarSeparator,
	SidebarTrigger,
	useSidebar,
};
