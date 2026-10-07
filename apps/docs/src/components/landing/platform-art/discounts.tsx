import { cn } from "../kit/cn";
import { hoverMotion } from "./shared";

import "./discounts.css";

export function DiscountArt() {
	return (
		<div className="flex w-full flex-1 flex-col items-center justify-center gap-3 px-7 pt-8 lg:px-8">
			<div
				data-pf-anim=""
				className={cn(
					hoverMotion,
					"pf-discounts__coupon relative h-24 w-60 text-fd-foreground motion-safe:group-hover:-rotate-2",
				)}
			>
				<svg
					viewBox="0 0 240 96"
					className="absolute inset-0 size-full drop-shadow-[0_1px_2px_rgb(0_0_0/0.06)]"
					fill="none"
				>
					<path
						d="M12.5 .5H227.5A12 12 0 0 1 239.5 12.5V38A10 10 0 0 0 239.5 58V83.5A12 12 0 0 1 227.5 95.5H12.5A12 12 0 0 1 .5 83.5V58A10 10 0 0 0 .5 38V12.5A12 12 0 0 1 12.5 .5Z"
						className="fill-fd-card dark:fill-fd-muted"
						stroke="currentColor"
						strokeOpacity="0.14"
					/>
					<path
						d="M172 8V88"
						stroke="currentColor"
						strokeOpacity="0.16"
						strokeDasharray="3 3"
					/>
				</svg>
				<div className="absolute inset-y-0 left-0 flex w-[172px] flex-col justify-center gap-1 pl-6">
					<span className="font-display text-2xl font-semibold tracking-tight">
						20% off
					</span>
					<span className="text-[11px] text-fd-muted-foreground">
						or a fixed amount
					</span>
				</div>
				<span className="absolute inset-y-0 right-0 flex w-[68px] items-center justify-center font-mono text-[10px] text-fd-muted-foreground">
					LAUNCH20
				</span>
			</div>
			{/* The price drop and the refund share one cell, so the card keeps the still art's height. */}
			<div className="grid place-items-center">
				<span
					data-pf-anim=""
					className="pf-discounts__price inline-flex items-center gap-2 text-xs font-medium tabular-nums [grid-area:1/1]"
				>
					<span data-pf-anim="" className="pf-discounts__was relative">
						KES 2,500
						<span
							data-pf-anim=""
							className="pf-discounts__strike absolute inset-x-0 top-1/2 h-px bg-current"
						/>
					</span>
					<span data-pf-anim="" className="pf-discounts__now text-brand-text">
						KES 2,000
					</span>
				</span>
				<span
					data-pf-anim=""
					className="pf-discounts__refund inline-flex items-center gap-1.5 rounded-full border border-fd-border px-2.5 py-1 text-[11px] text-fd-muted-foreground [grid-area:1/1]"
				>
					<svg
						viewBox="0 0 16 16"
						className="size-3.5 shrink-0"
						fill="none"
						stroke="currentColor"
						strokeWidth="1.5"
						strokeLinecap="round"
						strokeLinejoin="round"
					>
						<circle
							data-pf-anim=""
							className="pf-discounts__ring"
							cx="8"
							cy="8"
							r="6.25"
							pathLength="1"
						/>
						<path
							data-pf-anim=""
							className="pf-discounts__tick"
							d="m5.5 8.2 1.7 1.7 3.3-3.6"
							pathLength="1"
						/>
					</svg>
					Refund issued
				</span>
			</div>
		</div>
	);
}
