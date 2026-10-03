import type { ReactNode } from "react";

import { cn } from "./cn";

/** The one radius for every framed visual on the landing page. */
const frameRadius = "rounded-2xl";

const frameSurface = `overflow-hidden ${frameRadius} border border-fd-border bg-fd-card shadow-[0_24px_64px_-32px_rgb(0_0_0/0.5)]`;

export function FrameDots() {
	return (
		<span aria-hidden="true" className="flex shrink-0 items-center gap-1.5">
			<span className="size-2.5 rounded-full bg-current opacity-25" />
			<span className="size-2.5 rounded-full bg-current opacity-25" />
			<span className="size-2.5 rounded-full bg-current opacity-25" />
		</span>
	);
}

export function Frame({
	title,
	children,
	className,
}: {
	title?: string;
	children: ReactNode;
	className?: string;
}) {
	return (
		<div className={cn(frameSurface, className)}>
			<div className="flex h-10 items-center gap-3 border-b border-fd-border px-4 text-fd-muted-foreground">
				<FrameDots />
				{title ? (
					<span className="truncate font-mono text-xs">{title}</span>
				) : null}
			</div>
			{children}
		</div>
	);
}
