"use client";

import { CSPProvider } from "@base-ui/react/csp-provider";
import { Select as SelectPrimitive } from "@base-ui/react/select";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";
import { useFieldRequired } from "./field";
import { CheckIcon } from "./icons";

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

type SelectProps<
	Value = unknown,
	Multiple extends boolean | undefined = false,
> = SelectPrimitive.Root.Props<Value, Multiple> & {
	nonce?: string;
};

function Select<Value, Multiple extends boolean | undefined = false>({
	nonce,
	...props
}: SelectProps<Value, Multiple>) {
	const root = <SelectPrimitive.Root {...props} />;
	return nonce !== undefined ? (
		<CSPProvider nonce={nonce}>{root}</CSPProvider>
	) : (
		root
	);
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
	size?: "default" | "sm";
};

const SelectTrigger = forwardRef<HTMLButtonElement, SelectTriggerProps>(
	function SelectTrigger(
		{ className, children, size = "default", ...props },
		ref,
	) {
		const required = useFieldRequired();
		return (
			<SelectPrimitive.Trigger
				ref={ref}
				data-slot="select-trigger"
				data-size={size}
				aria-required={required || undefined}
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
	portal?: boolean;
};

const SelectContent = forwardRef<HTMLDivElement, SelectContentProps>(
	function SelectContent(
		{
			className,
			side = "bottom",
			align = "start",
			sideOffset = 6,
			portal = true,
			...props
		},
		ref,
	) {
		const popup = (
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
		);
		return portal ? (
			<SelectPrimitive.Portal>{popup}</SelectPrimitive.Portal>
		) : (
			popup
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
