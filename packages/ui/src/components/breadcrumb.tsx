"use client";

import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

function ChevronRight() {
	return (
		<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
			<path
				d="m6 4 4 4-4 4"
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}

const Breadcrumb = forwardRef<HTMLElement, ComponentPropsWithoutRef<"nav">>(
	function Breadcrumb({ className, ...props }, ref) {
		return (
			<nav
				ref={ref}
				aria-label="breadcrumb"
				data-slot="breadcrumb"
				className={cn("senly-breadcrumb", className)}
				{...props}
			/>
		);
	},
);

const BreadcrumbList = forwardRef<
	HTMLOListElement,
	ComponentPropsWithoutRef<"ol">
>(function BreadcrumbList({ className, ...props }, ref) {
	return (
		<ol
			ref={ref}
			data-slot="breadcrumb-list"
			className={cn("senly-breadcrumb__list", className)}
			{...props}
		/>
	);
});

const BreadcrumbItem = forwardRef<
	HTMLLIElement,
	ComponentPropsWithoutRef<"li">
>(function BreadcrumbItem({ className, ...props }, ref) {
	return (
		<li
			ref={ref}
			data-slot="breadcrumb-item"
			className={cn("senly-breadcrumb__item", className)}
			{...props}
		/>
	);
});

const BreadcrumbLink = forwardRef<
	HTMLAnchorElement,
	ComponentPropsWithoutRef<"a">
>(function BreadcrumbLink({ className, ...props }, ref) {
	return (
		<a
			ref={ref}
			data-slot="breadcrumb-link"
			className={cn("senly-breadcrumb__link", className)}
			{...props}
		/>
	);
});

const BreadcrumbPage = forwardRef<
	HTMLSpanElement,
	ComponentPropsWithoutRef<"span">
>(function BreadcrumbPage({ className, ...props }, ref) {
	return (
		<span
			ref={ref}
			role="link"
			aria-disabled="true"
			aria-current="page"
			data-slot="breadcrumb-page"
			className={cn("senly-breadcrumb__page", className)}
			{...props}
		/>
	);
});

function BreadcrumbSeparator({
	className,
	children,
	...props
}: ComponentPropsWithoutRef<"li">) {
	return (
		<li
			role="presentation"
			aria-hidden="true"
			data-slot="breadcrumb-separator"
			className={cn("senly-breadcrumb__separator", className)}
			{...props}
		>
			{children ?? <ChevronRight />}
		</li>
	);
}

function BreadcrumbEllipsis({
	className,
	...props
}: ComponentPropsWithoutRef<"span">) {
	return (
		<span
			role="presentation"
			aria-hidden="true"
			data-slot="breadcrumb-ellipsis"
			className={cn("senly-breadcrumb__ellipsis", className)}
			{...props}
		>
			…
		</span>
	);
}

export {
	Breadcrumb,
	BreadcrumbEllipsis,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbPage,
	BreadcrumbSeparator,
};
