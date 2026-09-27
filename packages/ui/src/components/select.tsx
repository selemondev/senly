"use client";

import { Select as SelectPrimitive } from "@base-ui/react/select";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

function ChevronIcon() {
	return (
		<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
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

type SelectProps<
	Value = unknown,
	Multiple extends boolean | undefined = false,
> = SelectPrimitive.Root.Props<Value, Multiple>;

// Generic like the primitive, so callers' callbacks receive the value type
// their `value` carries rather than `unknown`.
function Select<Value, Multiple extends boolean | undefined = false>(
	props: SelectProps<Value, Multiple>,
) {
	return <SelectPrimitive.Root {...props} />;
}

const SelectValue = forwardRef<
	HTMLSpanElement,
	ComponentPropsWithoutRef<typeof SelectPrimitive.Value>
>(function SelectValue(props, ref) {
	return (
		<SelectPrimitive.Value ref={ref} data-slot="select-value" {...props} />
	);
});

type SelectTriggerProps = ComponentPropsWithoutRef<
	typeof SelectPrimitive.Trigger
> & {
	/** `sm` is 28px, flush with `sm` and `icon-sm` buttons. */
	size?: "default" | "sm";
};

const SelectTrigger = forwardRef<HTMLButtonElement, SelectTriggerProps>(
	function SelectTrigger(
		{ className, children, size = "default", ...props },
		ref,
	) {
		return (
			<SelectPrimitive.Trigger
				ref={ref}
				data-slot="select-trigger"
				data-size={size}
				className={cn(
					"senly-select-trigger",
					size === "sm" && "senly-select-trigger--size-sm",
					className,
				)}
				{...props}
			>
				{children}
				<SelectPrimitive.Icon className="senly-select-trigger__icon">
					<ChevronIcon />
				</SelectPrimitive.Icon>
			</SelectPrimitive.Trigger>
		);
	},
);

type SelectContentProps = ComponentPropsWithoutRef<
	typeof SelectPrimitive.Popup
> & {
	side?: SelectPrimitive.Positioner.Props["side"];
	align?: SelectPrimitive.Positioner.Props["align"];
	sideOffset?: number;
};

const SelectContent = forwardRef<HTMLDivElement, SelectContentProps>(
	function SelectContent(
		{ className, side = "bottom", align = "start", sideOffset = 6, ...props },
		ref,
	) {
		return (
			<SelectPrimitive.Portal>
				<SelectPrimitive.Positioner
					className="senly-select__positioner"
					side={side}
					align={align}
					sideOffset={sideOffset}
					alignItemWithTrigger={false}
				>
					<SelectPrimitive.Popup
						ref={ref}
						data-slot="select-content"
						className={cn("senly-select", className)}
						{...props}
					/>
				</SelectPrimitive.Positioner>
			</SelectPrimitive.Portal>
		);
	},
);

const SelectItem = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof SelectPrimitive.Item>
>(function SelectItem({ className, children, ...props }, ref) {
	return (
		<SelectPrimitive.Item
			ref={ref}
			data-slot="select-item"
			className={cn("senly-select__item", className)}
			{...props}
		>
			<SelectPrimitive.ItemIndicator className="senly-select__item-indicator">
				<CheckIcon />
			</SelectPrimitive.ItemIndicator>
			<SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
		</SelectPrimitive.Item>
	);
});

const SelectGroup = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof SelectPrimitive.Group>
>(function SelectGroup(props, ref) {
	return (
		<SelectPrimitive.Group ref={ref} data-slot="select-group" {...props} />
	);
});

const SelectLabel = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof SelectPrimitive.GroupLabel>
>(function SelectLabel({ className, ...props }, ref) {
	return (
		<SelectPrimitive.GroupLabel
			ref={ref}
			data-slot="select-label"
			className={cn("senly-select__label", className)}
			{...props}
		/>
	);
});

const SelectSeparator = forwardRef<
	HTMLDivElement,
	ComponentPropsWithoutRef<typeof SelectPrimitive.Separator>
>(function SelectSeparator({ className, ...props }, ref) {
	return (
		<SelectPrimitive.Separator
			ref={ref}
			data-slot="select-separator"
			className={cn("senly-select__separator", className)}
			{...props}
		/>
	);
});

export type { SelectContentProps, SelectProps, SelectTriggerProps };
export {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectLabel,
	SelectSeparator,
	SelectTrigger,
	SelectValue,
};
