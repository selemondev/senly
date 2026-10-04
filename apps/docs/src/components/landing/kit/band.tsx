import type { ReactNode } from "react";

interface BandProps {
	/** `inverse` renders the children in the opposite theme to the page. */
	tone: "inverse";
	/** Edges that meet the neighbouring section with a chamfered tab instead of a straight line. */
	notch?: "top" | "bottom" | "both";
	children: ReactNode;
}

/** Full-bleed band whose fd and senly tokens (and the `dark:` variant) belong to the other theme. */
export function Band({ tone, notch, children }: BandProps) {
	return (
		<div
			data-band={tone}
			data-notch={notch}
			className="band relative isolate ml-[calc(50%-50vw+var(--scrollbar-width,0px)/2)] w-[calc(100vw-var(--scrollbar-width,0px))] px-4 text-fd-foreground"
		>
			<div aria-hidden="true" className="band-surface absolute inset-0 -z-10" />
			{children}
		</div>
	);
}
