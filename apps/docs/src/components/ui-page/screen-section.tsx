import type { ReactNode } from "react";

import type { ScreenCopy } from "./copy";

/** One screen of the UI page: title and line, the live component, then its features in a row. */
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
				<div className="flex flex-col gap-3">
					<h2
						id={`${copy.id}-title`}
						className="font-display text-3xl font-semibold tracking-tight text-balance text-fd-foreground sm:text-4xl"
					>
						{copy.title}
					</h2>
					<p className="max-w-xl text-base text-pretty text-fd-muted-foreground">
						{copy.lede}
					</p>
				</div>
				<div className="min-w-0">{demo}</div>
				<ul className="grid grid-cols-1 border-t border-fd-border sm:grid-cols-2 lg:grid-cols-4">
					{copy.features.map((feature) => (
						<li
							key={feature.title}
							className="flex flex-col gap-1 border-b border-fd-border py-5 sm:odd:pr-6 sm:even:border-l sm:even:pl-6 lg:border-l lg:px-6 lg:first:border-l-0 lg:first:pl-0 lg:last:pr-0"
						>
							<p className="text-sm font-medium text-fd-foreground">
								{feature.title}
							</p>
							<p className="text-sm text-fd-muted-foreground">{feature.text}</p>
						</li>
					))}
				</ul>
			</div>
		</section>
	);
}
