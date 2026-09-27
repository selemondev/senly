"use client";

import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

function CheckIcon() {
	return (
		<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
			<path
				d="M13 4.5 6.5 11 3.5 8"
				stroke="currentColor"
				strokeWidth="2"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}

// Generic like the primitive, so callers' callbacks receive the item type
// their `items` and `value` carry rather than `unknown`.
function Combobox<Value, Multiple extends boolean | undefined = false>(
	props: ComboboxPrimitive.Root.Props<Value, Multiple>,
) {
	return <ComboboxPrimitive.Root {...props} />;
}

const ComboboxInput = forwardRef<
	HTMLInputElement,
	ComponentPropsWithoutRef<typeof ComboboxPrimitive.Input>
>(function ComboboxInput({ className, ...props }, ref) {
	return (
		<ComboboxPrimitive.Input
			ref={ref}
			data-slot="combobox-input"
			className={cn("senly-input", className)}
			{...props}
		/>
	);
});

type ComboboxContentProps = ComponentPropsWithoutRef<
	typeof ComboboxPrimitive.Popup
> & {
	sideOffset?: number;
};

const ComboboxContent = forwardRef<HTMLDivElement, ComboboxContentProps>(
	function ComboboxContent(
		{ className, children, sideOffset = 6, ...props },
		ref,
	) {
		return (
			<ComboboxPrimitive.Portal>
				<ComboboxPrimitive.Positioner
					className="senly-select__positioner"
					sideOffset={sideOffset}
				>
					<ComboboxPrimitive.Popup
						ref={ref}
						data-slot="combobox-content"
						className={cn("senly-select", className)}
						{...props}
					>
						{children}
					</ComboboxPrimitive.Popup>
				</ComboboxPrimitive.Positioner>
			</ComboboxPrimitive.Portal>
		);
	},
);

const ComboboxList = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof ComboboxPrimitive.List>
>(function ComboboxList(props, ref) {
	return (
		<ComboboxPrimitive.List ref={ref} data-slot="combobox-list" {...props} />
	);
});

const ComboboxItem = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof ComboboxPrimitive.Item>
>(function ComboboxItem({ className, children, ...props }, ref) {
	return (
		<ComboboxPrimitive.Item
			ref={ref}
			data-slot="combobox-item"
			className={cn("senly-select__item", className)}
			{...props}
		>
			<ComboboxPrimitive.ItemIndicator className="senly-select__item-indicator">
				<CheckIcon />
			</ComboboxPrimitive.ItemIndicator>
			{children}
		</ComboboxPrimitive.Item>
	);
});

function ComboboxEmpty({
	className,
	...props
}: ComponentPropsWithoutRef<typeof ComboboxPrimitive.Empty>) {
	return (
		<ComboboxPrimitive.Empty
			data-slot="combobox-empty"
			className={cn("senly-combobox__empty", className)}
			{...props}
		/>
	);
}

const ComboboxGroup = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof ComboboxPrimitive.Group>
>(function ComboboxGroup(props, ref) {
	return (
		<ComboboxPrimitive.Group ref={ref} data-slot="combobox-group" {...props} />
	);
});

const ComboboxGroupLabel = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof ComboboxPrimitive.GroupLabel>
>(function ComboboxGroupLabel({ className, ...props }, ref) {
	return (
		<ComboboxPrimitive.GroupLabel
			ref={ref}
			data-slot="combobox-group-label"
			className={cn("senly-select__label", className)}
			{...props}
		/>
	);
});

const ComboboxSeparator = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof ComboboxPrimitive.Separator>
>(function ComboboxSeparator({ className, ...props }, ref) {
	return (
		<ComboboxPrimitive.Separator
			ref={ref}
			data-slot="combobox-separator"
			className={cn("senly-select__separator", className)}
			{...props}
		/>
	);
});

export type { ComboboxContentProps };
export {
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxGroup,
	ComboboxGroupLabel,
	ComboboxInput,
	ComboboxItem,
	ComboboxList,
	ComboboxSeparator,
};
