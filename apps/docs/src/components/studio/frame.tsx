import type { ReactNode } from "react";

import { cn } from "@/components/landing/kit/cn";

export function StudioFrame({
	label,
	children,
	className,
	address = "studio.senly.app",
}: {
	label: string;
	children: ReactNode;
	className?: string;
	address?: string;
}) {
	return (
		<div
			role="region"
			aria-label={label}
			className={cn(
				"@container flex flex-col overflow-hidden rounded-xl border border-fd-border bg-fd-card text-fd-foreground",
				className,
			)}
		>
			<div className="flex h-8 shrink-0 items-center gap-3 border-b border-fd-border bg-fd-muted px-3">
				<span aria-hidden="true" className="flex w-10 shrink-0 gap-1.5">
					<span className="size-2 rounded-full bg-fd-foreground/15" />
					<span className="size-2 rounded-full bg-fd-foreground/15" />
					<span className="size-2 rounded-full bg-fd-foreground/15" />
				</span>
				<span className="mx-auto flex h-5 min-w-0 items-center gap-1.5 rounded-md border border-fd-border bg-fd-card px-2.5 font-mono text-[10.5px] text-fd-muted-foreground @min-[26rem]:w-48 @min-[26rem]:justify-center">
					<span
						aria-hidden="true"
						className="size-1.5 shrink-0 rounded-full bg-[var(--senly-color-success)]"
					/>
					<span className="truncate">{address}</span>
				</span>
				<span aria-hidden="true" className="w-10 shrink-0" />
			</div>
			<div className="flex min-h-0 flex-1 flex-col">{children}</div>
		</div>
	);
}
