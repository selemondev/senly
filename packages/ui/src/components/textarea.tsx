"use client";

import type { ComponentPropsWithoutRef } from "react";
import { forwardRef } from "react";

import { cn } from "../lib/utils";

type TextareaProps = ComponentPropsWithoutRef<"textarea">;

const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(
	function Textarea({ className, ...props }, ref) {
		return (
			<textarea
				ref={ref}
				data-slot="textarea"
				className={cn("senly-textarea", className)}
				{...props}
			/>
		);
	},
);

export type { TextareaProps };
export { Textarea };
