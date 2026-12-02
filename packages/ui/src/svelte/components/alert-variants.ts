import type { ClassValue } from "clsx";

import { cn } from "./cn.js";

export type AlertVariant = "default" | "destructive" | "warning";

export interface AlertVariantOptions {
	variant?: AlertVariant;
	class?: ClassValue;
}

export function alertVariants(options: AlertVariantOptions = {}): string {
	const { variant = "default" } = options;
	return cn("senly-alert", `senly-alert--${variant}`, options.class);
}
