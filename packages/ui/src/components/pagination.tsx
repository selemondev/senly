"use client";

import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

function ChevronLeft() {
	return (
		<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
			<path
				d="m10 4-4 4 4 4"
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}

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

function Pagination({ className, ...props }: ComponentPropsWithoutRef<"nav">) {
	return (
		<nav
			aria-label="pagination"
			data-slot="pagination"
			className={cn("senly-pagination", className)}
			{...props}
		/>
	);
}

const PaginationContent = forwardRef<
	HTMLUListElement,
	ComponentPropsWithoutRef<"ul">
>(function PaginationContent({ className, ...props }, ref) {
	return (
		<ul
			ref={ref}
			data-slot="pagination-content"
			className={cn("senly-pagination__content", className)}
			{...props}
		/>
	);
});

const PaginationItem = forwardRef<
	HTMLLIElement,
	ComponentPropsWithoutRef<"li">
>(function PaginationItem({ className, ...props }, ref) {
	return (
		<li
			ref={ref}
			data-slot="pagination-item"
			className={cn("senly-pagination__item", className)}
			{...props}
		/>
	);
});

type PaginationLinkProps = ComponentPropsWithoutRef<"a"> & {
	isActive?: boolean;
};

const PaginationLink = forwardRef<HTMLAnchorElement, PaginationLinkProps>(
	function PaginationLink({ className, isActive, ...props }, ref) {
		return (
			<a
				ref={ref}
				aria-current={isActive ? "page" : undefined}
				data-slot="pagination-link"
				data-active={isActive ? "true" : undefined}
				className={cn(
					"senly-pagination__link",
					isActive && "senly-pagination__link--active",
					className,
				)}
				{...props}
			/>
		);
	},
);

function PaginationPrevious({
	className,
	...props
}: ComponentPropsWithoutRef<"a">) {
	return (
		<a
			aria-label="Go to previous page"
			data-slot="pagination-previous"
			className={cn("senly-pagination__link", className)}
			{...props}
		>
			<ChevronLeft />
			<span>Previous</span>
		</a>
	);
}

function PaginationNext({
	className,
	...props
}: ComponentPropsWithoutRef<"a">) {
	return (
		<a
			aria-label="Go to next page"
			data-slot="pagination-next"
			className={cn("senly-pagination__link", className)}
			{...props}
		>
			<span>Next</span>
			<ChevronRight />
		</a>
	);
}

function PaginationEllipsis({
	className,
	...props
}: ComponentPropsWithoutRef<"span">) {
	return (
		<span
			aria-hidden="true"
			data-slot="pagination-ellipsis"
			className={cn("senly-pagination__ellipsis", className)}
			{...props}
		>
			…
		</span>
	);
}

export type { PaginationLinkProps };
export {
	Pagination,
	PaginationContent,
	PaginationEllipsis,
	PaginationItem,
	PaginationLink,
	PaginationNext,
	PaginationPrevious,
};
