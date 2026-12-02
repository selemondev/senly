export type AlertVariant = "default" | "destructive" | "warning";

export interface AlertVariantOptions {
	variant?: AlertVariant;
	class?: string;
}

export function alertVariants(options: AlertVariantOptions = {}): string {
	const { variant = "default" } = options;
	return ["senly-alert", `senly-alert--${variant}`, options.class]
		.filter(Boolean)
		.join(" ");
}
