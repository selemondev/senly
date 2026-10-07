import { cn } from "../kit/cn";
import { raised } from "./shared";

import "./entitlements.css";

const unlocks = [
	{ label: "Features", left: "left-[16.4%]", chip: "pf-ent__chip--features" },
	{ label: "Credits", left: "left-1/2", chip: "pf-ent__chip--credits" },
	{ label: "License key", left: "left-[83.6%]", chip: "pf-ent__chip--license" },
];

/** Overlay segments the brand line draws, in the order the grants land. */
const lines = [
	{ d: "M140 30V54", className: "pf-ent__line--trunk" },
	{ d: "M140 54H58Q46 54 46 66V96", className: "pf-ent__line--features" },
	{ d: "M140 54V96", className: "pf-ent__line--credits" },
	{ d: "M140 54H222Q234 54 234 66V96", className: "pf-ent__line--license" },
];

export function EntitlementArt() {
	return (
		<div className="flex w-full flex-1 items-center justify-center px-7 pt-8 lg:px-8">
			<div className="relative aspect-[280/136] w-full max-w-[18rem]">
				<svg
					viewBox="0 0 280 136"
					className="absolute inset-0 size-full text-fd-foreground/15"
					fill="none"
					stroke="currentColor"
				>
					<path d="M140 30V96M140 54H58Q46 54 46 66V96M140 54H222Q234 54 234 66V96" />
					{lines.map((line) => (
						<path
							key={line.className}
							d={line.d}
							pathLength={1}
							strokeWidth={1.25}
							data-pf-anim=""
							className={cn("pf-ent__line", line.className)}
						/>
					))}
				</svg>
				<span
					data-pf-anim=""
					className={cn(
						raised,
						"pf-ent__pill absolute top-0 left-1/2 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-medium whitespace-nowrap text-fd-foreground",
					)}
				>
					{/* CheckIcon's markup, inlined so the tick can carry data-pf-anim and draw in. */}
					<svg
						viewBox="0 0 16 16"
						className="size-3.5 shrink-0 text-[var(--senly-color-success-subtle-foreground)]"
						fill="none"
						stroke="currentColor"
						strokeWidth="1.5"
						strokeLinecap="round"
						strokeLinejoin="round"
					>
						<circle cx="8" cy="8" r="6.25" />
						<path
							data-pf-anim=""
							className="pf-ent__check"
							d="m5.5 8.2 1.7 1.7 3.3-3.6"
						/>
					</svg>
					Payment cleared
				</span>
				{unlocks.map((unlock) => (
					<span
						key={unlock.label}
						data-pf-anim=""
						className={cn(
							"pf-ent__chip absolute top-[70.6%] -translate-x-1/2 rounded-lg border border-fd-border bg-fd-card px-2.5 py-1 text-[11px] whitespace-nowrap text-fd-muted-foreground dark:bg-fd-muted",
							unlock.left,
							unlock.chip,
						)}
					>
						{unlock.label}
					</span>
				))}
			</div>
		</div>
	);
}
