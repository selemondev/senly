"use client";

import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

type DivProps = ComponentPropsWithoutRef<"div">;

const Card = forwardRef<HTMLDivElement, DivProps>(function Card(
	{ className, ...props },
	ref,
) {
	return (
		<div
			ref={ref}
			data-slot="card"
			className={cn("senly-card", className)}
			{...props}
		/>
	);
});

const CardHeader = forwardRef<HTMLDivElement, DivProps>(function CardHeader(
	{ className, ...props },
	ref,
) {
	return (
		<div
			ref={ref}
			data-slot="card-header"
			className={cn("senly-card__header", className)}
			{...props}
		/>
	);
});

const CardTitle = forwardRef<HTMLDivElement, DivProps>(function CardTitle(
	{ className, ...props },
	ref,
) {
	return (
		<div
			ref={ref}
			data-slot="card-title"
			className={cn("senly-card__title", className)}
			{...props}
		/>
	);
});

const CardDescription = forwardRef<HTMLDivElement, DivProps>(
	function CardDescription({ className, ...props }, ref) {
		return (
			<div
				ref={ref}
				data-slot="card-description"
				className={cn("senly-card__description", className)}
				{...props}
			/>
		);
	},
);

const CardAction = forwardRef<HTMLDivElement, DivProps>(function CardAction(
	{ className, ...props },
	ref,
) {
	return (
		<div
			ref={ref}
			data-slot="card-action"
			className={cn("senly-card__action", className)}
			{...props}
		/>
	);
});

const CardContent = forwardRef<HTMLDivElement, DivProps>(function CardContent(
	{ className, ...props },
	ref,
) {
	return (
		<div
			ref={ref}
			data-slot="card-content"
			className={cn("senly-card__content", className)}
			{...props}
		/>
	);
});

const CardFooter = forwardRef<HTMLDivElement, DivProps>(function CardFooter(
	{ className, ...props },
	ref,
) {
	return (
		<div
			ref={ref}
			data-slot="card-footer"
			className={cn("senly-card__footer", className)}
			{...props}
		/>
	);
});

export {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
};
