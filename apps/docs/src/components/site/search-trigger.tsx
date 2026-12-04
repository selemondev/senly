"use client";

import { useSearchContext } from "fumadocs-ui/contexts/search";
import type { FullSearchTriggerProps } from "fumadocs-ui/layouts/shared/slots/search-trigger";
import { Search } from "lucide-react";

import { cn } from "../landing/kit/cn";

const KBD_CLASS =
	"inline-flex items-center gap-0.5 rounded-md border bg-fd-background px-1.5 font-sans text-xs";

export function FullSearchTrigger({
	hideIfDisabled,
	className,
	...props
}: FullSearchTriggerProps) {
	const { enabled, open, setOpenSearch } = useSearchContext();
	if (hideIfDisabled && !enabled) return null;
	return (
		<button
			type="button"
			data-search-full=""
			aria-haspopup="dialog"
			aria-expanded={open}
			{...props}
			onClick={() => setOpenSearch(true)}
			className={cn(
				"inline-flex items-center gap-2 whitespace-nowrap rounded-lg border bg-fd-secondary/50 p-1.5 ps-2 text-sm text-fd-muted-foreground transition-colors hover:bg-fd-accent hover:text-fd-accent-foreground",
				className,
			)}
		>
			<Search className="size-4" />
			Search documentation
			<kbd className={cn(KBD_CLASS, "ms-auto")}>
				<span data-mod-key-label="meta">⌘</span>
				<span data-mod-key-label="ctrl">Ctrl</span>
				<span>K</span>
			</kbd>
		</button>
	);
}
