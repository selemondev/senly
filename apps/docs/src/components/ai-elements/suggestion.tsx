"use client";

import { cn } from "@senly/ui/react";
import { Button } from "@senly/ui/react/button";
import type { ComponentProps } from "react";

export type SuggestionsProps = ComponentProps<"div">;

export const Suggestions = ({
	className,
	children,
	...props
}: SuggestionsProps) => (
	<div
		className="w-full overflow-x-auto whitespace-nowrap [scrollbar-width:none]"
		{...props}
	>
		<div className={cn("flex w-max flex-nowrap items-center gap-2", className)}>
			{children}
		</div>
	</div>
);

export type SuggestionProps = Omit<ComponentProps<typeof Button>, "onClick"> & {
	suggestion: string;
	onClick?: (suggestion: string) => void;
};

export const Suggestion = ({
	suggestion,
	onClick,
	className,
	variant = "outline",
	size = "sm",
	children,
	...props
}: SuggestionProps) => (
	<Button
		className={cn("cursor-pointer rounded-full px-4", className)}
		onClick={() => onClick?.(suggestion)}
		size={size}
		type="button"
		variant={variant}
		{...props}
	>
		{children || suggestion}
	</Button>
);
