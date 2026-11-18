import type { ComponentProps } from "react";

import { cn } from "./cn";
import type { PackageManager } from "./package-manager";
import ICONS from "./package-manager-icons.json";

const BODIES: Record<PackageManager, string> = {
	...ICONS,
	pnpm: ICONS.pnpm.replace('fill="#fff"', 'fill="currentColor"'),
};

export function PackageManagerLogo({
	manager,
	className,
	...rest
}: {
	manager: PackageManager;
	className?: string;
} & Omit<ComponentProps<"svg">, "dangerouslySetInnerHTML">) {
	return (
		<svg
			{...rest}
			aria-hidden="true"
			viewBox="0 0 32 32"
			className={cn("size-3.5 shrink-0 text-fd-foreground", className)}
			dangerouslySetInnerHTML={{ __html: BODIES[manager] }}
		/>
	);
}
