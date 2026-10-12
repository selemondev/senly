import type { ComponentProps } from "react";

import { cn } from "./cn";
import { FRAMEWORK_COLORS, type Framework } from "./framework";
import PATHS from "./framework-icons.json";

// Paths are the simple-icons marks (CC0) on a 24×24 grid.
export function FrameworkLogo({
	framework,
	className,
	style,
	...rest
}: {
	framework: Framework;
	className?: string;
} & Omit<ComponentProps<"svg">, "children" | "dangerouslySetInnerHTML">) {
	const { light, dark } = FRAMEWORK_COLORS[framework];
	return (
		<svg
			{...rest}
			aria-hidden="true"
			viewBox="0 0 24 24"
			fill="currentColor"
			style={{ color: `light-dark(${light}, ${dark})`, ...style }}
			className={cn("size-3.5 shrink-0", className)}
		>
			<path d={PATHS[framework]} />
		</svg>
	);
}
