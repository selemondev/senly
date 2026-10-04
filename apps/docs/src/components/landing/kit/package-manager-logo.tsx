import { siBun, siNpm, siPnpm, siYarn } from "simple-icons";

import { cn } from "./cn";
import type { PackageManager } from "./package-manager";

const LOGOS: Record<PackageManager, { path: string; className: string }> = {
	npm: { path: siNpm.path, className: "text-[#cb3837]" },
	pnpm: { path: siPnpm.path, className: "text-[#f69220]" },
	yarn: { path: siYarn.path, className: "text-[#2c8ebb]" },
	// Bun's brand mark is near-black, which disappears on the dark page.
	bun: { path: siBun.path, className: "text-fd-foreground" },
};

export function PackageManagerLogo({
	manager,
	className,
}: {
	manager: PackageManager;
	className?: string;
}) {
	const logo = LOGOS[manager];
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 24 24"
			fill="currentColor"
			className={cn("size-3.5 shrink-0", logo.className, className)}
		>
			<path d={logo.path} />
		</svg>
	);
}
