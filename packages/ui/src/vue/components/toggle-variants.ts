export type ToggleVariant = "default" | "outline";

export type ToggleSize = "sm" | "default" | "lg";

export interface ToggleVariantOptions {
	variant?: ToggleVariant;
	size?: ToggleSize;
	class?: string;
}

export function toggleVariants(options: ToggleVariantOptions = {}): string {
	const { variant = "default", size = "default" } = options;
	return [
		"senly-toggle",
		`senly-toggle--${variant}`,
		size === "default" ? "senly-toggle--size-default" : `senly-toggle--${size}`,
		options.class,
	]
		.filter(Boolean)
		.join(" ");
}
