import { cn } from "../kit/cn";

/** A raised fragment of product UI: neutral shadow only, no colour. */
export const raised =
	"border border-fd-border bg-fd-card shadow-[0_1px_2px_rgb(0_0_0/0.04),0_8px_24px_-12px_rgb(0_0_0/0.16)] dark:bg-fd-muted dark:shadow-[0_1px_2px_rgb(0_0_0/0.4),0_8px_24px_-12px_rgb(0_0_0/0.6)]";

export const fadeEnds =
	"[mask-image:linear-gradient(to_bottom,transparent,black_24%,black_76%,transparent)]";

export const fadeBottom =
	"[mask-image:linear-gradient(to_bottom,black_55%,transparent_96%)]";

export const hoverMotion =
	"motion-safe:transition-transform motion-safe:duration-500 motion-safe:ease-out";

export function CheckIcon({ className }: { className?: string }) {
	return (
		<svg
			viewBox="0 0 16 16"
			className={cn("size-3.5 shrink-0", className)}
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<circle cx="8" cy="8" r="6.25" />
			<path d="m5.5 8.2 1.7 1.7 3.3-3.6" />
		</svg>
	);
}

export function ReplayIcon({ className }: { className?: string }) {
	return (
		<svg
			viewBox="0 0 16 16"
			className={cn("size-3.5 shrink-0", className)}
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<path d="M3 8a5 5 0 1 0 1.5-3.55" />
			<path d="M3 2.5v2.75h2.75" />
		</svg>
	);
}

export function EnvelopeIcon({ className }: { className?: string }) {
	return (
		<svg
			viewBox="0 0 16 16"
			className={cn("size-3.5 shrink-0", className)}
			fill="none"
			stroke="currentColor"
			strokeWidth="1.25"
			strokeLinejoin="round"
		>
			<rect x="2" y="3.5" width="12" height="9" rx="1.5" />
			<path d="m2.5 4.5 5.5 4 5.5-4" />
		</svg>
	);
}
