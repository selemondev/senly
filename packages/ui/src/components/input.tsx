"use client";

import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

type InputProps = ComponentPropsWithoutRef<"input">;

const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
	{ className, type = "text", ...props },
	ref,
) {
	return (
		<input
			ref={ref}
			type={type}
			data-slot="input"
			className={cn("senly-input", className)}
			{...props}
		/>
	);
});

export type { InputProps };
export { Input };
