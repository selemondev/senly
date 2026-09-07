"use client";

import { Button as ButtonPrimitive } from "@base-ui/react/button";
import type { VariantProps } from "class-variance-authority";
import { cva } from "class-variance-authority";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

const buttonVariants = cva("senly-button", {
	variants: {
		variant: {
			default: "senly-button--default",
			outline: "senly-button--outline",
			secondary: "senly-button--secondary",
			ghost: "senly-button--ghost",
			destructive: "senly-button--destructive",
			link: "senly-button--link",
		},
		size: {
			default: "senly-button--size-default",
			xs: "senly-button--size-xs",
			sm: "senly-button--size-sm",
			lg: "senly-button--size-lg",
			icon: "senly-button--size-icon",
			"icon-xs": "senly-button--size-icon-xs",
			"icon-sm": "senly-button--size-icon-sm",
			"icon-lg": "senly-button--size-icon-lg",
		},
	},
	defaultVariants: {
		variant: "default",
		size: "default",
	},
});

type ButtonProps = ButtonPrimitive.Props & VariantProps<typeof buttonVariants>;

const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
	{
		className,
		variant = "default",
		size = "default",
		type = "button",
		...props
	},
	ref,
) {
	return (
		<ButtonPrimitive
			ref={ref}
			type={type}
			data-slot="button"
			data-variant={variant}
			data-size={size}
			className={cn(buttonVariants({ variant, size, className }))}
			{...props}
		/>
	);
});

export type { ButtonProps };
export { Button, buttonVariants };
