import type { ReactNode } from "react";

import { cn } from "./cn";

interface SectionBaseProps {
	id: string;
	label: string;
	title: string;
	continuation?: string;
	lede: string;
	children: ReactNode;
	wide?: boolean;
}

/** Exactly one action per section: a text link, or a custom node such as a CommandChip. */
export type SectionProps = SectionBaseProps &
	(
		| { action: { label: string; href: string }; actionSlot?: never }
		| { action?: never; actionSlot: ReactNode }
	);

export function Section({
	id,
	label,
	title,
	continuation,
	lede,
	action,
	actionSlot,
	children,
	wide,
}: SectionProps) {
	const external = action ? /^https?:/.test(action.href) : false;
	return (
		<section
			id={id}
			data-playback-scope=""
			aria-labelledby={`${id}-title`}
			className="scroll-mt-16 py-12 md:py-24"
		>
			<div
				className={cn(
					"mx-auto flex w-full flex-col gap-8 md:gap-12",
					wide ? "max-w-7xl" : "max-w-5xl",
				)}
			>
				<header className="flex max-w-2xl flex-col items-start gap-4">
					<p className="font-mono text-xs font-medium uppercase tracking-[0.14em] text-brand-text">
						{label}
					</p>
					<h2
						id={`${id}-title`}
						className="font-display text-3xl font-semibold tracking-tight text-balance text-fd-foreground sm:text-4xl lg:text-5xl"
					>
						{title}
						{continuation ? (
							<span className="text-fd-muted-foreground"> {continuation}</span>
						) : null}
					</h2>
					<p className="max-w-xl text-base text-pretty text-fd-muted-foreground md:text-lg">
						{lede}
					</p>
					{action ? (
						<a
							href={action.href}
							{...(external ? { target: "_blank", rel: "noreferrer" } : {})}
							className="group -my-1 inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-fd-foreground underline-offset-4 hover:underline focus-visible:underline"
						>
							{action.label}
							<svg
								aria-hidden="true"
								viewBox="0 0 16 16"
								className="size-4 transition-transform group-hover:translate-x-0.5"
								fill="none"
								stroke="currentColor"
								strokeWidth="1.5"
								strokeLinecap="round"
								strokeLinejoin="round"
							>
								<path d="M3 8h10M9 4l4 4-4 4" />
							</svg>
						</a>
					) : (
						actionSlot
					)}
				</header>
				<div className="min-w-0">{children}</div>
			</div>
		</section>
	);
}
