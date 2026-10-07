import { cn } from "./cn";
import type { PackageManager } from "./package-manager";
import ICONS from "./package-manager-icons.json";

// Bodies are the vscode-icons `file-type-*` marks (MIT), copied from Iconify's 32×32 set.
// pnpm's white squares follow the text colour so they stay visible on the light band.
const BODIES: Record<PackageManager, string> = {
	...ICONS,
	pnpm: ICONS.pnpm.replace('fill="#fff"', 'fill="currentColor"'),
};

export function PackageManagerLogo({
	manager,
	className,
}: {
	manager: PackageManager;
	className?: string;
}) {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 32 32"
			className={cn("size-3.5 shrink-0 text-fd-foreground", className)}
			dangerouslySetInnerHTML={{ __html: BODIES[manager] }}
		/>
	);
}
