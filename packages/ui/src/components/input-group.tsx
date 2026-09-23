"use client";

import type { VariantProps } from "class-variance-authority";
import { cva } from "class-variance-authority";
import type { ComponentPropsWithoutRef, MouseEvent } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";
import type { ButtonProps } from "./button";
import { Button } from "./button";
import type { InputProps } from "./input";
import { Input } from "./input";
import type { TextareaProps } from "./textarea";
import { Textarea } from "./textarea";

type InputGroupProps = ComponentPropsWithoutRef<"div">;

const InputGroup = forwardRef<HTMLDivElement, InputGroupProps>(
	function InputGroup({ className, ...props }, ref) {
		return (
			<div
				ref={ref}
				role="group"
				data-slot="input-group"
				className={cn("senly-input-group", className)}
				{...props}
			/>
		);
	},
);

const inputGroupAddonVariants = cva("senly-input-group__addon", {
	variants: {
		align: {
			"inline-start": "senly-input-group__addon--inline-start",
			"inline-end": "senly-input-group__addon--inline-end",
			"block-start": "senly-input-group__addon--block-start",
			"block-end": "senly-input-group__addon--block-end",
		},
	},
	defaultVariants: {
		align: "inline-start",
	},
});

type InputGroupAddonProps = ComponentPropsWithoutRef<"div"> &
	VariantProps<typeof inputGroupAddonVariants>;

/**
 * Chrome around the control (an icon, a prefix, an action). It follows the
 * control in the DOM so assistive tech reads the field first, and CSS moves it
 * to its visual side. A click on it lands in the control, as a click on the
 * control's own padding would — unless the click was meant for a button.
 */
const InputGroupAddon = forwardRef<HTMLDivElement, InputGroupAddonProps>(
	function InputGroupAddon(
		{ className, align = "inline-start", onClick, ...props },
		ref,
	) {
		return (
			<div
				ref={ref}
				role="group"
				data-slot="input-group-addon"
				data-align={align}
				className={cn(inputGroupAddonVariants({ align }), className)}
				onClick={(event: MouseEvent<HTMLDivElement>) => {
					onClick?.(event);
					if (event.defaultPrevented) return;
					// SAFETY: a click inside the addon targets one of its element
					// descendants (or the addon itself), never a bare text node.
					if ((event.target as Element).closest("button")) return;
					event.currentTarget.parentElement
						?.querySelector<HTMLElement>(".senly-input-group__control")
						?.focus();
				}}
				{...props}
			/>
		);
	},
);

type InputGroupButtonProps = Omit<ButtonProps, "size"> & {
	size?: "xs" | "sm" | "icon-xs" | "icon-sm";
};

const InputGroupButton = forwardRef<HTMLButtonElement, InputGroupButtonProps>(
	function InputGroupButton({ variant = "ghost", size = "xs", ...props }, ref) {
		return <Button ref={ref} variant={variant} size={size} {...props} />;
	},
);

type InputGroupTextProps = ComponentPropsWithoutRef<"span">;

const InputGroupText = forwardRef<HTMLSpanElement, InputGroupTextProps>(
	function InputGroupText({ className, ...props }, ref) {
		return (
			<span
				ref={ref}
				data-slot="input-group-text"
				className={cn("senly-input-group__text", className)}
				{...props}
			/>
		);
	},
);

const InputGroupInput = forwardRef<HTMLInputElement, InputProps>(
	function InputGroupInput({ className, ...props }, ref) {
		return (
			<Input
				ref={ref}
				data-slot="input-group-control"
				className={cn("senly-input-group__control", className)}
				{...props}
			/>
		);
	},
);

const InputGroupTextarea = forwardRef<HTMLTextAreaElement, TextareaProps>(
	function InputGroupTextarea({ className, ...props }, ref) {
		return (
			<Textarea
				ref={ref}
				data-slot="input-group-control"
				className={cn("senly-input-group__control", className)}
				{...props}
			/>
		);
	},
);

export type {
	InputGroupAddonProps,
	InputGroupButtonProps,
	InputGroupProps,
	InputGroupTextProps,
};
export {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
	InputGroupText,
	InputGroupTextarea,
};
