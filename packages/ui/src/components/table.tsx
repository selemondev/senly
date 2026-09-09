"use client";

import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

const Table = forwardRef<HTMLTableElement, ComponentPropsWithoutRef<"table">>(
	function Table({ className, ...props }, ref) {
		return (
			<div data-slot="table-container" className="senly-table__container">
				<table
					ref={ref}
					data-slot="table"
					className={cn("senly-table", className)}
					{...props}
				/>
			</div>
		);
	},
);

const TableHeader = forwardRef<
	HTMLTableSectionElement,
	ComponentPropsWithoutRef<"thead">
>(function TableHeader({ className, ...props }, ref) {
	return (
		<thead
			ref={ref}
			data-slot="table-header"
			className={cn("senly-table__header", className)}
			{...props}
		/>
	);
});

const TableBody = forwardRef<
	HTMLTableSectionElement,
	ComponentPropsWithoutRef<"tbody">
>(function TableBody({ className, ...props }, ref) {
	return (
		<tbody
			ref={ref}
			data-slot="table-body"
			className={cn("senly-table__body", className)}
			{...props}
		/>
	);
});

const TableFooter = forwardRef<
	HTMLTableSectionElement,
	ComponentPropsWithoutRef<"tfoot">
>(function TableFooter({ className, ...props }, ref) {
	return (
		<tfoot
			ref={ref}
			data-slot="table-footer"
			className={cn("senly-table__footer", className)}
			{...props}
		/>
	);
});

const TableRow = forwardRef<
	HTMLTableRowElement,
	ComponentPropsWithoutRef<"tr">
>(function TableRow({ className, ...props }, ref) {
	return (
		<tr
			ref={ref}
			data-slot="table-row"
			className={cn("senly-table__row", className)}
			{...props}
		/>
	);
});

const TableHead = forwardRef<
	HTMLTableCellElement,
	ComponentPropsWithoutRef<"th">
>(function TableHead({ className, ...props }, ref) {
	return (
		<th
			ref={ref}
			data-slot="table-head"
			className={cn("senly-table__head", className)}
			{...props}
		/>
	);
});

const TableCell = forwardRef<
	HTMLTableCellElement,
	ComponentPropsWithoutRef<"td">
>(function TableCell({ className, ...props }, ref) {
	return (
		<td
			ref={ref}
			data-slot="table-cell"
			className={cn("senly-table__cell", className)}
			{...props}
		/>
	);
});

const TableCaption = forwardRef<
	HTMLTableCaptionElement,
	ComponentPropsWithoutRef<"caption">
>(function TableCaption({ className, ...props }, ref) {
	return (
		<caption
			ref={ref}
			data-slot="table-caption"
			className={cn("senly-table__caption", className)}
			{...props}
		/>
	);
});

export {
	Table,
	TableBody,
	TableCaption,
	TableCell,
	TableFooter,
	TableHead,
	TableHeader,
	TableRow,
};
