import type { ReactNode } from "react";

interface BandProps {
	tone: "inverse";
	notch?: "top" | "bottom" | "both";
	children: ReactNode;
}

export function Band({ tone, notch, children }: BandProps) {
	return (
		<div
			data-band={tone}
			data-notch={notch}
			className="band relative isolate ml-[calc(50%-50cqw)] w-[100cqw] px-4 text-fd-foreground"
		>
			<div aria-hidden="true" className="band-surface absolute inset-0 -z-10" />
			{children}
		</div>
	);
}
