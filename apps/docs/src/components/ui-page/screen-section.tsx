import type { ReactNode } from "react";

import type { ScreenCopy } from "./copy";

export function ScreenSection({
	copy,
	demo,
}: {
	copy: ScreenCopy;
	demo: ReactNode;
}) {
	return (
		<section
			id={copy.id}
			data-playback-scope=""
			aria-labelledby={`${copy.id}-title`}
			className="scroll-mt-16 py-10 md:py-14"
		>
			<div className="mx-auto flex w-full max-w-7xl flex-col gap-8">
				<div className="flex flex-col items-center gap-3 text-center">
					<h2
						id={`${copy.id}-title`}
						className="font-display text-3xl font-semibold tracking-tight text-balance text-fd-foreground sm:text-4xl"
					>
						{copy.title}
					</h2>
					<p className="mx-auto max-w-xl text-base text-pretty text-fd-muted-foreground">
						{copy.lede}
					</p>
				</div>
				<div className="min-w-0">{demo}</div>
			</div>
		</section>
	);
}
