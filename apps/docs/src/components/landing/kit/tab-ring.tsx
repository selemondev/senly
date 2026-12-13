import { cn } from "./cn";

import "./tab-ring.css";
export function TabRing({
	selected,
	progress,
	showOnMobile = false,
}: {
	selected: boolean;
	progress: number;
	showOnMobile?: boolean;
}) {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 12 12"
			className={cn(
				"size-3 shrink-0 -rotate-90",
				!showOnMobile && "hidden sm:block",
			)}
		>
			<circle
				cx="6"
				cy="6"
				r="4.5"
				fill="none"
				stroke="currentColor"
				strokeOpacity="0.2"
				strokeWidth="1.5"
			/>
			<circle
				cx="6"
				cy="6"
				r="4.5"
				fill="none"
				stroke="var(--color-brand)"
				strokeWidth="1.5"
				pathLength={1}
				strokeDasharray="1"
				strokeDashoffset={selected ? 1 - progress : 1}
				className="transition-[stroke-dashoffset] duration-700 ease-out motion-reduce:transition-none"
			/>
		</svg>
	);
}
