import type { ClassValue } from "clsx";

import { cn } from "./cn.js";

export type ButtonVariant =
	| "default"
	| "outline"
	| "secondary"
	| "ghost"
	| "destructive"
	| "destructive-outline"
	| "info"
	| "link";

export type ButtonSize =
	| "default"
	| "xs"
	| "sm"
	| "lg"
	| "icon"
	| "icon-xs"
	| "icon-sm"
	| "icon-lg";

export type BadgeVariant = "default" | "secondary" | "outline" | "destructive";

export interface ButtonVariantOptions {
	variant?: ButtonVariant;
	size?: ButtonSize;
	class?: ClassValue;
}

export interface BadgeVariantOptions {
	variant?: BadgeVariant;
	class?: ClassValue;
}

export function buttonVariants(options: ButtonVariantOptions = {}): string {
	const { variant = "default", size = "default" } = options;
	return cn(
		"senly-button",
		`senly-button--${variant}`,
		`senly-button--size-${size}`,
		options.class,
	);
}

export function badgeVariants(options: BadgeVariantOptions = {}): string {
	const { variant = "default" } = options;
	return cn("senly-badge", `senly-badge--${variant}`, options.class);
}
