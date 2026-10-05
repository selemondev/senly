"use client";

import { cn } from "@senly/ui";
import {
	Popover,
	PopoverContent,
	PopoverTitle,
	PopoverTrigger,
} from "@senly/ui/popover";
import type { ComponentProps, ReactNode } from "react";

// Adapted from the registry's dialog + cmdk version: a popover with a plain combobox input and
// listbox, since @senly/ui has no command primitive. Logos are passed in rather than fetched
// from models.dev, so nothing loads from a remote URL at runtime.

export type ModelSelectorProps = ComponentProps<typeof Popover>;

export const ModelSelector = (props: ModelSelectorProps) => (
	<Popover {...props} />
);

export type ModelSelectorTriggerProps = ComponentProps<typeof PopoverTrigger>;

export const ModelSelectorTrigger = (props: ModelSelectorTriggerProps) => (
	<PopoverTrigger {...props} />
);

export type ModelSelectorContentProps = ComponentProps<
	typeof PopoverContent
> & {
	title?: ReactNode;
};

export const ModelSelectorContent = ({
	className,
	children,
	title = "Model selector",
	...props
}: ModelSelectorContentProps) => (
	<PopoverContent className={cn("p-0", className)} {...props}>
		<PopoverTitle className="sr-only">{title}</PopoverTitle>
		{children}
	</PopoverContent>
);

export type ModelSelectorInputProps = ComponentProps<"input">;

export const ModelSelectorInput = ({
	className,
	...props
}: ModelSelectorInputProps) => (
	<input
		autoComplete="off"
		className={cn(
			"h-9 w-full min-w-0 bg-transparent text-sm outline-none placeholder:text-muted-foreground",
			className,
		)}
		role="combobox"
		{...props}
	/>
);

export type ModelSelectorListProps = ComponentProps<"ul">;

export const ModelSelectorList = ({
	className,
	...props
}: ModelSelectorListProps) => (
	<ul
		className={cn("flex flex-col gap-0.5", className)}
		role="listbox"
		{...props}
	/>
);

export type ModelSelectorEmptyProps = ComponentProps<"li">;

export const ModelSelectorEmpty = ({
	className,
	...props
}: ModelSelectorEmptyProps) => (
	<li
		className={cn("px-2 py-3 text-sm text-muted-foreground", className)}
		role="presentation"
		{...props}
	/>
);

export type ModelSelectorItemProps = ComponentProps<"li"> & {
	selected?: boolean;
	highlighted?: boolean;
};

export const ModelSelectorItem = ({
	className,
	selected,
	highlighted,
	...props
}: ModelSelectorItemProps) => (
	<li
		aria-selected={selected}
		className={cn(
			"flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm",
			highlighted && "bg-accent",
			className,
		)}
		data-highlighted={highlighted ? "" : undefined}
		role="option"
		{...props}
	/>
);

export type ModelSelectorLogoProps = ComponentProps<"span"> & {
	logo: ReactNode;
};

export const ModelSelectorLogo = ({
	className,
	logo,
	...props
}: ModelSelectorLogoProps) => (
	<span
		className={cn(
			"grid size-5 shrink-0 place-items-center rounded-sm border",
			className,
		)}
		{...props}
	>
		{logo}
	</span>
);

export type ModelSelectorNameProps = ComponentProps<"span">;

export const ModelSelectorName = ({
	className,
	...props
}: ModelSelectorNameProps) => (
	<span className={cn("flex-1 truncate text-left", className)} {...props} />
);
