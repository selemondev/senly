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
	class?: string;
}

export interface BadgeVariantOptions {
	variant?: BadgeVariant;
	class?: string;
}

export function buttonVariants(options: ButtonVariantOptions = {}): string {
	const { variant = "default", size = "default" } = options;
	return [
		"senly-button",
		`senly-button--${variant}`,
		`senly-button--size-${size}`,
		options.class,
	]
		.filter(Boolean)
		.join(" ");
}

export function badgeVariants(options: BadgeVariantOptions = {}): string {
	const { variant = "default" } = options;
	return ["senly-badge", `senly-badge--${variant}`, options.class]
		.filter(Boolean)
		.join(" ");
}
