import type { ClassValue } from "clsx";

import { cn } from "./cn.js";

export type ToggleVariant = "default" | "outline";

export type ToggleSize = "sm" | "default" | "lg";

export interface ToggleVariantOptions {
	variant?: ToggleVariant;
	size?: ToggleSize;
	class?: ClassValue;
}

const sizeClass: Record<ToggleSize, string> = {
	sm: "senly-toggle--sm",
	default: "senly-toggle--size-default",
	lg: "senly-toggle--lg",
};

export function toggleVariants(options: ToggleVariantOptions = {}): string {
	const { variant = "default", size = "default" } = options;
	return cn(
		"senly-toggle",
		`senly-toggle--${variant}`,
		sizeClass[size],
		options.class,
	);
}
